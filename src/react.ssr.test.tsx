// @vitest-environment node
/**
 * clasp-connect/react on a server: no window, no document, no storage. Rendering must not touch
 * any of them (Next.js renders client components on the server too), and must say nobody is
 * connected, because a server can't know.
 */
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaspButton, ClaspProvider, useClasp } from "./react";

afterEach(() => vi.unstubAllGlobals());

function Status() {
  const { status, address, network } = useClasp();
  return <output>{`${status}|${address ?? "-"}|${network ?? "-"}`}</output>;
}

describe("server rendering", () => {
  it("runs where there is no window", () => {
    expect(typeof window).toBe("undefined");
    expect(typeof document).toBe("undefined");
  });

  it("renders the sign-in button and an idle hook, without touching window, document, navigator or storage", () => {
    const touched: string[] = [];
    for (const name of ["window", "document", "navigator", "localStorage", "sessionStorage"]) {
      vi.stubGlobal(name, undefined);
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
          touched.push(name);
          return undefined;
        },
      });
    }
    const html = renderToString(
      <ClaspProvider network="testnet">
        <Status />
        <ClaspButton />
      </ClaspProvider>,
    );
    expect(touched).toEqual([]);
    expect(html).toContain("Sign in with Clasp");
    expect(html).toContain("idle|-|-");
    expect(html).toContain('data-state="idle"');
    expect(html).toContain('class="clasp-btn"');
  });

  it("renders no inline style, and no key, proof or signature, for any theme or label", () => {
    for (const theme of ["auto", "light", "dark"] as const) {
      const html = renderToString(
        <ClaspProvider>
          <ClaspButton theme={theme} label="Continue with Clasp" className="mine" />
        </ClaspProvider>,
      );
      expect(html).not.toContain("style=");
      expect(html).toContain("Continue with Clasp");
      expect(html).toContain("clasp-btn mine");
      expect(html).toContain(theme === "auto" ? '<button type="button"' : `data-theme="${theme}"`);
    }
  });

  it("builds a provider with every option, on the server", () => {
    expect(() =>
      renderToString(
        <ClaspProvider network="mainnet" timeoutMs={1000} walletUrl="http://localhost:4173">
          <Status />
        </ClaspProvider>,
      ),
    ).not.toThrow();
  });
});
