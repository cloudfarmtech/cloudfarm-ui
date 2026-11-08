import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Some react-hooks rules are off below, which makes existing eslint-disable
    // comments redundant. They stay on purpose: each records why that effect is
    // written the way it is, and re-enabling a rule needs those reasons.
    // Reporting them as unused would pressure a contributor into deleting the
    // rationale.
    linterOptions: { reportUnusedDisableDirectives: "off" },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      // React Compiler readiness. The findings these rules report in the existing
      // code are structural rather than defects, so enabling them would gate
      // every change on an effects refactor. Core Rules of Hooks, TypeScript and
      // Next correctness rules stay errors.
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/use-memo": "off",
      // On. Memos that depend on the exact query fields they read carry a
      // disable stating why.
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    // The underscore-discard convention applies to every TypeScript file, `e2e`
    // included: its fixtures reshape API payloads by destructuring the keys they
    // mean to drop (`const { values: _v, ...row } = group`).
    files: ["**/*.{ts,tsx}"],
    rules: {
      // An underscore prefix marks a binding that exists to be discarded — most
      // often a destructured key being kept out of a rest spread, where deleting
      // it would change what the rest object carries.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    // Radix belongs behind a primitive. Screens and patterns compose the
    // primitive; they do not reach past it.
    files: ["src/app/**/*.{ts,tsx}", "src/components/patterns/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "radix-ui",
              message:
                "Wrap Radix in a primitive under src/components/ui, then compose that.",
            },
          ],
        },
      ],
    },
  },
  {
    // The 5000ms cliff. `userEvent.type()` dispatches a full key sequence per
    // character, and over a CONTROLLED input every one of them re-renders the
    // form — so a 256-character value costs seconds, not milliseconds, and can
    // cross vitest's 5000ms default.
    //
    // `user.paste()` sets the value in one event and is what these tests
    // actually mean: they are exercising a length rule, not keystroke handling.
    // A test that genuinely needs per-character behaviour can type a short
    // string, or disable this rule on the line and say why.
    //
    // Length, not slowness, is the trigger: a duration ratchet would have to
    // hold a threshold against a machine's load and would flake exactly when
    // the suite is busiest — which is when this class bites.
    files: ["**/*.test.{ts,tsx}", "e2e/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name='type'] CallExpression[callee.property.name='repeat']",
          message:
            "user.type() of a generated string pays a full key sequence per character. Use user.paste() (click the field first) and press any committing key with user.keyboard().",
        },
        {
          selector: "CallExpression[callee.property.name='type'] > Literal[value.length>80]",
          message:
            "user.type() of a long literal pays a full key sequence per character. Use user.paste() (click the field first), or keep the literal short if the test is about keystrokes.",
        },
      ],
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "playwright-report/**",
    "test-results/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
