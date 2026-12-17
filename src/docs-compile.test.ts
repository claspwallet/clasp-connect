/**
 * The docs compile. Every TypeScript sample in sdk/README.md, every example under
 * sdk/examples/ (the Vite + React project's sources as a project, and the HTML example's one
 * script as JavaScript) and, in the monorepo, where they exist, every sample on /developers,
 * is type-checked against the package's own built declarations, with the real wagmi,
 * @wagmi/core, @tanstack/react-query, viem and RainbowKit types.
 *
 * 0.4.0 shipped two samples that did not compile (`wallets: [claspWallet]` failed under
 * `strict`, and the EVM sample's `utf8hex` returned `string` where `0x${string}` is
 * needed), and nothing noticed. This is what notices.
 *
 * It reads nothing over the network and writes nothing to disk (compile-samples.ts). The
 * /developers half is skipped in the public mirror of sdk/, which has no components/; the
 * README and the examples are in the mirror, so they are checked there too.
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
 * The README's ```ts and ```tsx blocks, in order (a ```tsx block may use JSX). A block's name is its first line, so a failure says
 * which one it was.
 */
function readmeSamples(): Sample[] {
  const text = readFileSync(join(SDK_DIR, "README.md"), "utf8");
  const blocks = [...text.matchAll(/```(tsx?)\n([\s\S]*?)```/g)].map((m) => ({ lang: m[1], code: m[2] }));
  return blocks.map(({ lang, code }, i) => ({
    name: `README block ${i + 1} (${code.split("\n")[0].slice(0, 60)})`,
    code,
    // A ```tsx fence is the author saying the block has JSX; a ```ts one is compiled as plain TypeScript.
    jsx: lang === "tsx",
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
  {
    /** Compiled on its own, as a `.ts` module. */
    typescript?: string[];
    /** Compiled on its own, as a `.tsx` module (it has JSX). */
    tsx?: string[];
    together?: string[];
    other?: string[];
  }
> = {
  "DevIntro.tsx": {},
  "DevPaths.tsx": {},
  "DevHow.tsx": { other: ["WIRE"] },
  "DevInstall.tsx": { other: ["INSTALL_SDK", "INSTALL_WAGMI"] },
  "DevReact.tsx": { tsx: ["PROVIDER", "HOOK", "SIGN_IN"] },
  "DevWagmi.tsx": { tsx: ["WAGMI_CONFIG", "CONNECT_HOOK"], typescript: ["RAINBOWKIT", "USAGE"] },
  "DevVerify.tsx": { typescript: ["PAGE", "SERVER"] },
  "DevByow.tsx": { other: ["INSTALL_BYOW"] },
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
  SIGN_IN: "declare function sendToMyServer(result: unknown): void;",
  together: [
    "declare function siweMessage(host: string, address: string): string;",
    "declare const token: string;",
    "declare const spender: string;",
    // The challenge your server issued, fetched before the click (§06).
    "declare const challenge: string;",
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
  /** Every `.tsx` constant of the React section, which is held to the same network rule. */
  reactBlocks: Map<string, string>;
  unclassified: string[];
} {
  const samples: Sample[] = [];
  const togetherBlocks = new Map<string, string>();
  const reactBlocks = new Map<string, string>();
  const unclassified: string[] = [];
  const onDisk = readdirSync(SECTIONS_DIR).filter((f) => f.endsWith(".tsx"));
  for (const file of onDisk) {
    const rule = DEVELOPER_SAMPLES[file];
    if (!rule) {
      unclassified.push(`${file}: a section file this test has not been told about`);
      continue;
    }
    const known = new Set([
      ...(rule.typescript ?? []),
      ...(rule.tsx ?? []),
      ...(rule.together ?? []),
      ...(rule.other ?? []),
    ]);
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
    for (const name of rule.tsx ?? []) {
      const code = found.literals.get(name);
      if (code === undefined) continue;
      samples.push({ name: `/developers ${file} ${name}`, code, prelude: PRELUDES[name], jsx: true });
      if (file === "DevReact.tsx") reactBlocks.set(name, code);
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
  return { samples, togetherBlocks, reactBlocks, unclassified };
}

/* ---------- the examples ---------- */

const EXAMPLES_DIR = join(SDK_DIR, "examples");
const HTML_EXAMPLE = join(EXAMPLES_DIR, "html", "index.html");
const REACT_EXAMPLE_SRC = join(EXAMPLES_DIR, "vite-react", "src");
/** The HTML example imports the package from esm.sh at a pinned version; checked here as the package itself. */
const ESM_IMPORT = /https:\/\/esm\.sh\/clasp-connect@[0-9][^"']*/g;

/** Every .ts and .tsx file under a folder, with its path relative to it. */
function sourcesUnder(dir: string, rel = ""): { rel: string; code: string }[] {
  const out: { rel: string; code: string }[] = [];
  for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const here = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourcesUnder(dir, here));
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push({ rel: here, code: readFileSync(join(dir, here), "utf8") });
    }
  }
  return out;
}

/**
 * The examples as samples. The Vite + React project's sources are compiled as ONE project, so
 * the imports between its files keep working; its config and dev server (Node code) are not part
 * of what the browser runs and are not compiled here (the mirror's CI builds the project).
 * The HTML example's script is plain JavaScript, with its esm.sh import swapped for the package,
 * so a wrong method, option or result field in it fails like a wrong one in TypeScript would.
 */
function exampleSamples(): Sample[] {
  const samples: Sample[] = [];
  if (existsSync(HTML_EXAMPLE)) {
    const script = /<script type="module">([\s\S]*?)<\/script>/.exec(readFileSync(HTML_EXAMPLE, "utf8"))?.[1];
    if (script !== undefined) {
      samples.push({
        name: "examples/html/index.html (its module script)",
        code: script.replace(ESM_IMPORT, "clasp-connect"),
        js: true,
      });
    }
  }
  if (existsSync(REACT_EXAMPLE_SRC)) {
    for (const { rel, code } of sourcesUnder(REACT_EXAMPLE_SRC)) {
      samples.push({
        name: `examples/vite-react/src/${rel}`,
        code,
        path: `examples/vite-react/src/${rel}`,
      });
    }
  }
  return samples;
}

/* ---------- the run ---------- */

const readme = readmeSamples();
const examples = exampleSamples();
const developers = HAVE_DEVELOPERS_PAGE
  ? developerSamples()
  : {
      samples: [] as Sample[],
      togetherBlocks: new Map<string, string>(),
      reactBlocks: new Map<string, string>(),
      unclassified: [] as string[],
    };
const all = [...readme, ...examples, ...developers.samples];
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

describe("examples", () => {
  it("has the HTML example's script and the React example's sources to check", () => {
    expect(examples.some((e) => e.js)).toBe(true);
    expect(examples.filter((e) => e.path).length).toBeGreaterThanOrEqual(4);
  });

  for (const sample of examples) {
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

  // The React section's samples are held to the same two rules: the provider's network is the one
  // place it is set, and the samples without a provider say so in a comment.
  it.each([...developers.reactBlocks])("the React section's sample %s names its network and never says mainnet", (_name, code) => {
    expect(code).toContain("network");
    expect(code).not.toContain('"mainnet"');
  });

  it("the vanilla SDK section has exactly one sample that asks for Xahau, and it leaves the echo check to the SDK", () => {
    const asking = [...developers.togetherBlocks.values()].filter((code) => code.includes('ledger: "xahau"'));
    expect(asking).toHaveLength(1);
    // Since 0.6.0 the SDK rejects a Xahau answer with no echo itself (sdk/src/index.test.ts), so a
    // sample that teaches the check teaches something the reader no longer needs.
    expect(asking[0]).not.toContain('ledger !== "xahau"');
  });

  it("no sample on the page takes its sign-in challenge from the browser", () => {
    const code = [...developers.samples].map((sample) => sample.code).join("\n");
    expect(code).not.toMatch(/challenge:\s*crypto\.randomUUID\(\)/);
  });
});
