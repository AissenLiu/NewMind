import { defineConfig, globalIgnores } from "eslint/config";
import next from "eslint-config-next";

export default defineConfig([
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "dist/**",
    "node_modules/**",
    "src-tauri/**",
    "public/drawio/**",
    "public/diagram-engine/**",
    "public/sketch-assets/**",
    "marketing/**",
    "weknora-data/**",
    "note-assets/**",
    ".weknora-cache/**",
    ".weknora-runtime/**",
    ".drawio-cache/**",
    ".eslintcache",
    "next-env.d.ts",
    "**/*.min.js",
  ]),
  {
    extends: [...next],
    rules: {
      // React Compiler strict rules from eslint-config-next@16: surface as warnings while
      // keeping standard React hooks & Next.js checks strictly enforced as errors.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/immutability": "warn",
    },
  },
]);
