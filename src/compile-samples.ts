/**
 * Test support, not part of the package (tsconfig's `include` names only the entry points, so
 * this is never built, and `files` ships only `dist`): type-check TypeScript samples the way
 * an integrator would, against the package's own DECLARATIONS rather than its source.
 *
 * `declarationsOfPackage` compiles the entry points the way `npm run build` does and
 * keeps the `.d.ts` output in memory. `checkSamples` then compiles each sample as a module in
 * its own file, with every `clasp-connect` entry point (the list below) resolving to those
 * declarations and everything else (`@wagmi/core`, `viem`, `@rainbow-me/rainbowkit`, `react`) to
 * the real packages. A sample that uses JSX says so (`jsx: true`) and is compiled as a `.tsx`
 * file. A sample may also carry a `path`, so that a project's files (an example's `src/`) keep the
 * relative imports between them, and a plain-JavaScript sample (`js: true`, the one script in the
 * HTML example) is checked as JavaScript with the types the declarations give it. It is offline,
 * and writes nothing to disk.
 *
 * Why it exists: 0.4.0 shipped a README whose RainbowKit sample did not compile under
 * `strict` and a /developers sample that did not type-check, and nothing noticed, because
 * nothing ever compiled the docs.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SDK_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Where the declarations and the samples live, virtually, so module resolution finds `node_modules` above them. */
const VIRTUAL = join(SDK_DIR, "__virtual__");
const VIRTUAL_DIST = join(VIRTUAL, "dist");
const VIRTUAL_SAMPLES = join(VIRTUAL, "samples");

/** The package's entry points, as `exports` in package.json names them. */
const ENTRY_POINTS: Record<string, string> = {
  "clasp-connect": "index.d.ts",
  "clasp-connect/server": "server.d.ts",
  "clasp-connect/react": "react.d.ts",
  "clasp-connect/wagmi": "wagmi.d.ts",
  "clasp-connect/rainbowkit": "rainbowkit.d.ts",
};

export type Sample = {
  name: string;
  code: string;
  /** Declarations for what the sample's own prose says is "yours" (a function it calls but never defines). */
  prelude?: string;
  /**
   * The sample contains JSX, so it is compiled as a `.tsx` file. A plain `.ts` sample stays `.ts`:
   * in a `.tsx` file `<T>x` assertions and `<T>(x) => x` generic arrows mean something else.
   */
  jsx?: boolean;
  /**
   * Where the sample lives, relative to the samples' own folder. Give it to files that import one
   * another (`./App`), so the relative paths between them mean what they mean on disk. The
   * extension decides `.ts` or `.tsx`.
   */
  path?: string;
  /**
   * Plain JavaScript (a `<script type="module">`), checked as JavaScript. Looser than the
   * TypeScript samples on purpose: no `strict`, since a browser script has no annotations to
   * satisfy it. Wrong method names, wrong options and wrong result fields still fail, because they
   * come from the package's declarations.
   */
  js?: boolean;
};
export type SampleProblem = { sample: string; line: number; message: string };

function formatDiagnostic(d: ts.Diagnostic): string {
  return `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
}

/** The package's `.d.ts` files, as `npm run build` would write them, keyed by their virtual path. */
export function declarationsOfPackage(): Map<string, string> {
  const config = ts.readConfigFile(join(SDK_DIR, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error(formatDiagnostic(config.error));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, SDK_DIR);
  const options: ts.CompilerOptions = {
    ...parsed.options,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    outDir: VIRTUAL_DIST,
  };
  const program = ts.createProgram(parsed.fileNames, options);
  const out = new Map<string, string>();
  const emitted = program.emit(undefined, (file, text) => {
    if (file.endsWith(".d.ts")) out.set(file, text);
  });
  const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
  if (diagnostics.length > 0) {
    throw new Error(`The package does not compile:\n${diagnostics.map(formatDiagnostic).join("\n")}`);
  }
  for (const file of Object.values(ENTRY_POINTS)) {
    if (!out.has(join(VIRTUAL_DIST, file))) throw new Error(`${file} was not emitted`);
  }
  return out;
}

/** A compiler host that serves `virtual` files on top of the real file system. */
function overlayHost(options: ts.CompilerOptions, virtual: Map<string, string>): ts.CompilerHost {
  const base = ts.createCompilerHost(options, true);
  const dirs = new Set<string>();
  for (const file of virtual.keys()) {
    for (let d = dirname(file); d.length > SDK_DIR.length && !dirs.has(d); d = dirname(d)) dirs.add(d);
  }
  return {
    ...base,
    fileExists: (file) => virtual.has(file) || base.fileExists(file),
    readFile: (file) => virtual.get(file) ?? base.readFile(file),
    directoryExists: (dir) => dirs.has(dir) || (base.directoryExists?.(dir) ?? true),
    getSourceFile: (file, languageVersion, onError, shouldCreate) => {
      const text = virtual.get(file);
      return text === undefined
        ? base.getSourceFile(file, languageVersion, onError, shouldCreate)
        : ts.createSourceFile(file, text, languageVersion, true);
    },
    resolveModuleNameLiterals: (literals, containingFile, _redirected, opts) =>
      literals.map((literal) => {
        const entry = ENTRY_POINTS[literal.text];
        if (entry) {
          return {
            resolvedModule: {
              resolvedFileName: join(VIRTUAL_DIST, entry),
              extension: ts.Extension.Dts,
              isExternalLibraryImport: false,
            },
          };
        }
        const host: ts.ModuleResolutionHost = {
          fileExists: (f) => virtual.has(f) || base.fileExists(f),
          readFile: (f) => virtual.get(f) ?? base.readFile(f),
          directoryExists: (d) => dirs.has(d) || (base.directoryExists?.(d) ?? true),
          realpath: base.realpath,
          getCurrentDirectory: base.getCurrentDirectory,
        };
        return ts.resolveModuleName(literal.text, containingFile, opts, host);
      }),
    writeFile: () => {},
  };
}

/**
 * Compile each sample as its own module under `strict`, and return what the compiler says
 * about it. An empty list means every sample compiles. `declarations` can be passed in to
 * share one emit between calls. Plain-JavaScript samples (`js: true`) are compiled apart, as
 * JavaScript, so the looser rules they need never reach the TypeScript ones.
 */
export function checkSamples(
  samples: readonly Sample[],
  declarations: Map<string, string> = declarationsOfPackage(),
): SampleProblem[] {
  const typed = samples.filter((s) => !s.js);
  const plain = samples.filter((s) => s.js);
  return [
    ...(typed.length > 0 ? compileSamples(typed, declarations, { strict: true }) : []),
    ...(plain.length > 0
      ? compileSamples(plain, declarations, { strict: false, allowJs: true, checkJs: true })
      : []),
  ];
}

function compileSamples(
  samples: readonly Sample[],
  declarations: Map<string, string>,
  extra: ts.CompilerOptions,
): SampleProblem[] {
  const virtual = new Map<string, string>(declarations);
  const files = new Map<string, { sample: Sample; preludeLines: number }>();
  samples.forEach((sample, i) => {
    const prelude = sample.prelude ? `${sample.prelude}\n` : "";
    const ext = sample.js ? "js" : sample.jsx ? "tsx" : "ts";
    const file = join(VIRTUAL_SAMPLES, sample.path ?? `sample-${i}.${ext}`);
    virtual.set(file, prelude + sample.code);
    files.set(file, { sample, preludeLines: prelude === "" ? 0 : prelude.split("\n").length - 1 });
  });

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    noEmit: true,
    skipLibCheck: true,
    types: [],
    ...extra,
  };
  const program = ts.createProgram([...files.keys()], options, overlayHost(options, virtual));

  const problems: SampleProblem[] = [];
  for (const [file, { sample, preludeLines }] of files) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`${sample.name}: not compiled`);
    for (const d of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
      const at = d.start === undefined ? 0 : source.getLineAndCharacterOfPosition(d.start).line;
      problems.push({ sample: sample.name, line: at - preludeLines + 1, message: formatDiagnostic(d) });
    }
  }
  return problems;
}
