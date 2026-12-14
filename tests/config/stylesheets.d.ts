// Stylesheet imports in app files compile to empty modules in Node tests; this lets the tooling typecheck accept them.
declare module "*.css";
