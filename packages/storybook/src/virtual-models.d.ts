/// <reference types="vite/client" />

declare module 'virtual:zerospin-storybook-models' {
  const state: import('./modelData.js').IModelDiagramState;
  export default state;
}
