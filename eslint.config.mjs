import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescriptConfig from "eslint-config-next/typescript";

const config = [
  {
    ignores: [".next/**", "node_modules/**", "eval/results/**", "coverage/**"],
  },
  ...coreWebVitals,
  ...typescriptConfig,
  {
    rules: {
      // solc/solhint AST nodes and raw LLM JSON are genuinely untyped at the
      // trust boundary; they're narrowed by the sanitizers in lib/ before use.
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
];

export default config;
