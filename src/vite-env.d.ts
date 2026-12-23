// Not all of "vite/client": it says that a CSS module has any class. The classes of each one come from
// scripts/css-types.mjs; where they are missing, an import of a CSS module is an error
/// <reference types="vite/types/importMeta.d.ts" />

declare module "*.css" {}

declare module "*.svg" {
  const src: string;
  export default src;
}

declare module "*?raw" {
  const src: string;
  export default src;
}
