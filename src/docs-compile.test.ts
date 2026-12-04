/**
 * The docs compile. Every TypeScript sample in sdk/README.md, and (in the monorepo, where
 * they exist) every one on /developers, is type-checked under `strict` against the
 * package's own built declarations, with the real @wagmi/core, viem and RainbowKit types.
 *
 * 0.4.0 shipped two samples that did not compile (`wallets: [claspWallet]` failed under
 * `strict`, and the EVM sample's `utf8hex` returned `string` where `0x${string}` is
 * needed), and nothing noticed. This is what notices.
 *
 * It reads nothing over the network and writes nothing to disk (compile-samples.ts). The
 * /developers half is skipped in the public mirror of sdk/, which has no components/.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { checkSamples, type Sample, type SampleProblem } from "./compile-samples";

const SDK_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SECTIONS_DIR = join(SDK_DIR, "..", "components", "developers", "sections");
const HAVE_DEVELOPERS_PAGE = existsSync(SECTIONS_DIR);

/* ---------- README ---------- */

/**
 * The README's ```ts blocks, in order. A block's name is its first line, so a failure says
 * which one it was.
 */
function readmeSamples(): Sample[] {
  const text = readFileSync(join(SDK_DIR, "README.md"), "utf8");
  const blocks = [...text.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]);
  return blocks.map((code, i) => ({
    name: `README block ${i + 1} (${code.split("\n")[0].slice(0, 60)})`,
    code,
  }));
}

/* ---------- /developers ---------- */

/**
 * What /developers' section components say about the template-literal constants that hold
 * a code block. Every constant must be accounted for here, and every `<CodeBlock>` must
 * show a named constant, so a sample cannot be added without being either compiled or
 * explicitly marked as not TypeScript.
 *
 *  - `typescript`: compiled on its own, as a module.
 *  - `together`: compiled as ONE file, in this order, because §04's samples are meant to be
 *    pasted into a single file, and two of them declaring the same name would break that.
 *  - `other`: shell lines and an ASCII drawing.
 */
const DEVELOPER_SAMPLES: Record<
  string,
  { typescript?: string[]; together?: string[]; other?: string[] }
> = {
  "DevIntro.tsx": { other: ["WIRE"] },
  "DevInstall.tsx": { other: ["INSTALL_SDK", "INSTALL_WAGMI"] },
  "DevWagmi.tsx": { typescript: ["WAGMI_CONFIG", "RAINBOWKIT", "USAGE"] },
  "DevVanilla.tsx": {
    together: ["CLIENT", "XRPL", "XAHAU", "DUAL", "EVM", "TYPED", "ERRORS"],
  },
  "DevReference.tsx": {},
  "DevReview.tsx": {},
  "DevGotchas.tsx": {},
};

/** What the page's own prose calls "yours": named, never defined, in its samples. */
const PRELUDES: Record<string, string> = {
  USAGE: 'declare const config: import("@wagmi/core").Config;',
  together: [
    "declare function siweMessage(host: string, address: string): string;",
    "declare const token: string;",
    "declare const spender: string;",
  ].join("\n"),
};

type Found = {
  /** Template literals with no substitutions: name -> text. */
  literals: Map<string, string>;
  /** Top-level consts built from a template with substitutions (`npm i ${PKG}`, a URL). */
  built: Set<string>;
  /** What each `<CodeBlock>` shows: an identifier's name, or null when it is anything else. */
  blocks: (string | null)[];
};

function scan(file: string): Found {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const found: Found = { literals: new Map(), built: new Set(), blocks: [] };
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer) continue;
      if (ts.isNoSubstitutionTemplateLiteral(d.initializer)) {
        found.literals.set(d.name.text, d.initializer.text);
      } else if (ts.isTemplateExpression(d.initializer)) {
        found.built.add(d.name.text);
      }
    }
  }
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === "CodeBlock") {
      const kids = node.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
      const only = kids.length === 1 ? kids[0] : undefined;
      found.blocks.push(
        only && ts.isJsxExpression(only) && only.expression && ts.isIdentifier(only.expression)
          ? only.expression.text
          : null,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The compiled samples of /developers, and what the guard found wrong with how they are written. */
function developerSamples(): {
  samples: Sample[];
  /** The `together` constants one by one, for the rules each block is held to on its own. */
  togetherBlocks: Map<string, string>;
  unclassified: string[];
} {
  const samples: Sample[] = [];
  const togetherBlocks = new Map<string, string>();
  const unclassified: string[] = [];
  const onDisk = readdirSync(SECTIONS_DIR).filter((f) => f.endsWith(".tsx"));
  for (const file of onDisk) {
    const rule = DEVELOPER_SAMPLES[file];
    if (!rule) {
      unclassified.push(`${file}: a section file this test has not been told about`);
      continue;
    }
    const known = new Set([...(rule.typescript ?? []), ...(rule.together ?? []), ...(rule.other ?? [])]);
    const found = scan(join(SECTIONS_DIR, file));
    // A template with no substitutions is a block of text: it has to be compiled, or marked as not TypeScript.
    for (const name of found.literals.keys()) {
      if (!known.has(name)) unclassified.push(`${file}: ${name} is a template-literal constant not listed as typescript, together or other`);
    }
    found.blocks.forEach((shown, i) => {
      if (shown === null) unclassified.push(`${file}: <CodeBlock> #${i + 1} does not show a named constant`);
      else if (!known.has(shown)) unclassified.push(`${file}: <CodeBlock> shows ${shown}, which is not listed`);
    });
    for (const name of known) {
      if (!found.literals.has(name) && !found.built.has(name)) unclassified.push(`${file}: ${name} is listed here but is not a constant in the file`);
    }
    for (const name of rule.typescript ?? []) {
      const code = found.literals.get(name);
      if (code !== undefined) samples.push({ name: `/developers ${file} ${name}`, code, prelude: PRELUDES[name] });
    }
    if (rule.together) {
      for (const n of rule.together) togetherBlocks.set(n, found.literals.get(n) ?? "");
      const code = rule.together.map((n) => found.literals.get(n) ?? "").join("\n\n");
      samples.push({ name: `/developers ${file} (${rule.together.join(" + ")}, as one file)`, code, prelude: PRELUDES.together });
    }
  }
  for (const file of Object.keys(DEVELOPER_SAMPLES)) {
    if (!onDisk.includes(file)) unclassified.push(`${file}: listed here but not in components/developers/sections`);
  }
  return { samples, togetherBlocks, unclassified };
}

/* ---------- the run ---------- */

const readme = readmeSamples();
const developers = HAVE_DEVELOPERS_PAGE
  ? developerSamples()
  : { samples: [] as Sample[], togetherBlocks: new Map<string, string>(), unclassified: [] as string[] };
const all = [...readme, ...developers.samples];
let problems: SampleProblem[] = [];

beforeAll(() => {
  // One emit of the declarations, one program for every sample: a few seconds, not one each.
  problems = checkSamples(all);
}, 120_000);

describe("sdk/README.md", () => {
  it("has samples to check", () => {
    expect(readme.length).toBeGreaterThanOrEqual(3);
  });

  for (const sample of readme) {
    it(`compiles: ${sample.name}`, () => {
      expect(problems.filter((p) => p.sample === sample.name)).toEqual([]);
    });
  }
});

describe.skipIf(!HAVE_DEVELOPERS_PAGE)("/developers", () => {
  it("accounts for every code block on the page", () => {
    expect(developers.unclassified).toEqual([]);
  });

  it("has samples to check", () => {
    expect(developers.samples.length).toBeGreaterThanOrEqual(4);
  });

  for (const sample of developers.samples) {
    it(`compiles: ${sample.name}`, () => {
      expect(problems.filter((p) => p.sample === sample.name)).toEqual([]);
    });
  }

  // e2e/developers.spec.ts holds every sample in §04 to these two, in the browser: no sample may
  // spend real money by leaving the network out, and none says "mainnet". Here they are cheap.
  it.each([...developers.togetherBlocks])("§04 sample %s names its network and never says mainnet", (_name, code) => {
    expect(code).toContain("network");
    expect(code).not.toContain('"mainnet"');
  });

  it("§04 has exactly one sample that asks for Xahau, and it checks the echo", () => {
    const asking = [...developers.togetherBlocks.values()].filter((code) => code.includes('ledger: "xahau"'));
    expect(asking).toHaveLength(1);
    expect(asking[0]).toContain('ledger !== "xahau"');
  });
});
