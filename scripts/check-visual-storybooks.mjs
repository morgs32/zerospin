import { readFileSync } from 'node:fs';

const paths = process.argv.slice(2);
if (paths.length === 0) {
  throw new Error('Pass the index.json path for each visual-only Storybook.');
}

for (const path of paths) {
  const { entries } = JSON.parse(readFileSync(path, 'utf8'));
  const stories = Object.values(entries).filter(
    entry => entry.type === 'story',
  );
  if (stories.length === 0) {
    throw new Error(`No stories found in ${path}`);
  }
  for (const story of stories) {
    if (!Array.isArray(story.tags)) {
      throw new Error(`Missing story tags in ${path}: ${story.id}`);
    }
    if (story.tags.includes('play-fn')) {
      console.error(
        `${path}: ${story.id} has a play function. Storybook interactions belong in Zerospin examples.`,
      );
      process.exitCode = 1;
    }
  }
}
