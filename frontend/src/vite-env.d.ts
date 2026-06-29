/// <reference types="vite/client" />

// react-three-fiber v8 augments the *global* JSX namespace, but @types/react v19
// (pulled in transitively) resolves JSX via the automatic runtime to `React.JSX`.
// Bridge fiber's three.js intrinsic elements into React's JSX namespace so
// <group>, <primitive>, <ambientLight>, etc. typecheck in SeverityHeatmap3D.
import type { ThreeElements } from "@react-three/fiber";
declare module "react" {
  namespace JSX {
    interface IntrinsicElements extends ThreeElements {}
  }
}
