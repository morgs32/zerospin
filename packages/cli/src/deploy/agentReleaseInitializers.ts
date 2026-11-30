import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import ts from 'typescript';
import type { Plugin } from 'vite-plus';

import type { IReleaseSource } from './loadReleaseSources.js';

interface IReexport {
  specifier: string;
  exportName: string;
}

/** Follow the same ESM export bindings as the generated Worker, including named and star barrels. */
function findAgentInitializer(file: ts.SourceFile, exported: string) {
  const stars: IReexport[] = [];
  let local = exported;
  let explicitlyExported = false;
  for (const statement of file.statements) {
    if (ts.isExportAssignment(statement) && exported === 'default') {
      if (!ts.isIdentifier(statement.expression)) {
        return { initializer: statement.expression };
      }
      local = statement.expression.text;
      explicitlyExported = true;
      break;
    }
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue;
    const module = statement.moduleSpecifier;
    const specifier =
      module && ts.isStringLiteral(module) ? module.text : undefined;
    const clause = statement.exportClause;
    if (!clause && specifier && exported !== 'default') {
      stars.push({ specifier, exportName: exported });
    } else if (clause && ts.isNamedExports(clause)) {
      const entry = clause.elements.find(
        element => !element.isTypeOnly && element.name.text === exported,
      );
      if (!entry) continue;
      local = (entry.propertyName ?? entry.name).text;
      if (specifier) return { imports: [{ specifier, exportName: local }] };
      explicitlyExported = true;
      break;
    }
  }
  const bindings = new Map<string, ts.Expression>();
  const imported = new Map<string, IReexport>();
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) {
          continue;
        }
        const name = declaration.name.text;
        bindings.set(name, declaration.initializer);
        if (
          name === exported &&
          statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
        ) {
          explicitlyExported = true;
        }
      }
    }
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.importClause?.isTypeOnly
    ) {
      continue;
    }
    const specifier = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (clause?.name) {
      imported.set(clause.name.text, { specifier, exportName: 'default' });
    }
    const named = clause?.namedBindings;
    if (named && ts.isNamedImports(named)) {
      for (const entry of named.elements) {
        if (!entry.isTypeOnly) {
          imported.set(entry.name.text, {
            specifier,
            exportName: (entry.propertyName ?? entry.name).text,
          });
        }
      }
    }
  }
  // A default export or a local alias can name an imported or another local declaration.
  const seen = new Set<string>();
  while (explicitlyExported && !seen.has(local)) {
    seen.add(local);
    const origin = imported.get(local);
    if (origin) return { imports: [origin] };
    const initializer = bindings.get(local);
    if (!initializer) break;
    if (!ts.isIdentifier(initializer)) return { initializer };
    local = initializer.text;
  }
  return { imports: stars };
}

/** Mark only discovered declaration initializers as pure. All other top-level effects keep ordinary ESM semantics. */
export function agentReleaseInitializers(
  sources: readonly IReleaseSource[],
): Plugin {
  const initializers = new Map<string, Map<number, number>>();
  return {
    name: 'zerospin-agent-declarations',
    enforce: 'pre',
    async buildStart() {
      const pending = [...sources];
      const visited = new Map<string, Set<string>>();
      const files = new Map<string, ts.SourceFile>();
      for (const { modulePath, exportName } of pending) {
        const path = realpathSync(modulePath);
        const names = visited.get(path) ?? new Set<string>();
        if (names.has(exportName)) continue;
        names.add(exportName);
        visited.set(path, names);
        let file = files.get(path);
        if (!file) {
          file = ts.createSourceFile(
            path,
            await readFile(path, 'utf8'),
            ts.ScriptTarget.Latest,
            true,
          );
          files.set(path, file);
        }
        const { initializer, imports } = findAgentInitializer(file, exportName);
        if (initializer) {
          const ranges = initializers.get(path) ?? new Map<number, number>();
          ranges.set(initializer.getStart(file), initializer.end);
          initializers.set(path, ranges);
          continue;
        }
        for (const entry of imports ?? []) {
          const resolved = await this.resolve(entry.specifier, path);
          if (resolved && !resolved.external) {
            pending.push({
              modulePath: resolved.id,
              exportName: entry.exportName,
            });
          }
        }
      }
    },
    transform(code, id) {
      const ranges = initializers.get(id);
      if (!ranges) return;
      for (const [start, end] of Array.from(ranges).sort(
        ([left], [right]) => right - left,
      )) {
        code =
          code.slice(0, start) +
          '/* @__PURE__ */ (() => (' +
          code.slice(start, end) +
          '))()' +
          code.slice(end);
      }
      return code;
    },
  };
}
