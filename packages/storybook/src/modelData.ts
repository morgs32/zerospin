import type { ISystemSpec } from '@zerospin/core/system/types';

type IModelVersions = ISystemSpec['aggregates'][string]['modelVersions'];

export interface IModelDiagramData {
  aggregates: Record<string, IModelVersions>;
  services: Record<string, IModelVersions>;
}

export interface IModelDiagramState {
  data: IModelDiagramData | null;
  error: string | null;
}
