import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // .cache holds CI's downloaded Playwright browser; test-results its output.
  globalIgnores([".next/**", "out/**", "build/**", "data/**", ".cache/**", "test-results/**", "next-env.d.ts"]),
]);
