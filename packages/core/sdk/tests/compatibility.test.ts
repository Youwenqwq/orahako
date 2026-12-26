import { describe, expect, it } from "vitest"
import {
  evaluatePluginCompatibility,
  pickPluginReleaseMetadata,
  PLUGIN_API_VERSION,
  validateMarketplaceIndex,
  validatePluginManifest,
} from "../src"

describe("plugin scopes & compatibility evaluation", () => {
  it("validates scopes on manifests, pickPluginReleaseMetadata, and marketplace indexes", () => {
    const manifest = validatePluginManifest({
      id: "ysu.bus",
      name: "校园巴士",
      version: "1.0.0",
      apiVersion: PLUGIN_API_VERSION,
      kind: "feature",
      entry: "index.js",
      scopes: ["ysu"],
    })
    expect(manifest.scopes).toEqual(["ysu"])
    expect(pickPluginReleaseMetadata(manifest).scopes).toEqual(["ysu"])

    expect(() =>
      validatePluginManifest({
        id: "ysu.bus",
        name: "校园巴士",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        scopes: [],
      })
    ).toThrow(/scopes/)

    expect(() =>
      validatePluginManifest({
        id: "ysu.bus",
        name: "校园巴士",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        scopes: ["ysu", "ysu"],
      })
    ).toThrow(/scopes/)

    const index = validateMarketplaceIndex({
      schemaVersion: 1,
      updatedAt: "2026-01-01T00:00:00Z",
      plugins: [
        {
          id: "ysu.bus",
          name: "校园巴士",
          summary: "YSU bus",
          author: "test",
          trust: "verified",
          versions: [
            {
              version: "1.0.0",
              apiVersion: PLUGIN_API_VERSION,
              platforms: ["web"],
              scopes: ["ysu"],
              zipUrl: "https://example.com/ysu-bus.zip",
              sha256: "a".repeat(64),
              size: 123,
              publishedAt: "2026-01-01T00:00:00Z",
            },
          ],
        },
      ],
    })
    expect(index.plugins[0]?.versions[0]?.scopes).toEqual(["ysu"])
  })

  it("only requires the material bridge for Harmony themes, not feature fallbacks", () => {
    const theme = {
      id: "demo.material",
      kind: "theme" as const,
      nativeCapabilities: ["native.immersive-material@1"],
    }
    const legacy = { platform: "harmony", scopeId: null, nativeCapabilities: [] }
    expect(evaluatePluginCompatibility(theme, legacy)).toEqual({
      compatible: false,
      reason: { kind: "harmony-theme-unavailable" },
    })
    expect(evaluatePluginCompatibility({ ...theme, kind: "feature" }, legacy).compatible).toBe(true)
    for (const platform of ["android", "web"]) {
      expect(evaluatePluginCompatibility(theme, { ...legacy, platform }).compatible).toBe(true)
    }
    expect(
      evaluatePluginCompatibility(theme, {
        ...legacy,
        nativeCapabilities: theme.nativeCapabilities,
      }).compatible
    ).toBe(true)
  })

  it("evaluates scope, provider allowlist, requires, and inject compatibility", () => {
    // Scope mismatch
    expect(
      evaluatePluginCompatibility({ id: "ysu.bus", scopes: ["ysu"] }, { scopeId: "zmu" })
    ).toEqual({
      compatible: false,
      reason: { kind: "scope", requiredScopes: ["ysu"], currentScopeId: "zmu" },
    })

    // Scope match & wildcard / omitted scopes
    expect(
      evaluatePluginCompatibility({ id: "ysu.bus", scopes: ["ysu"] }, { scopeId: "ysu" })
    ).toEqual({ compatible: true })
    expect(evaluatePluginCompatibility({ id: "community.2048" }, { scopeId: "zmu" })).toEqual({
      compatible: true,
    })

    // Provider supportedPlugins allowlist
    expect(
      evaluatePluginCompatibility(
        { id: "ysu.grades" },
        { scopeId: "ysu", supportedPlugins: ["ysu.schedule"] }
      )
    ).toEqual({
      compatible: false,
      reason: { kind: "provider-unsupported", pluginId: "ysu.grades" },
    })
    expect(
      evaluatePluginCompatibility(
        { id: "community.2048", providerIndependent: true },
        { scopeId: "ysu", supportedPlugins: ["ysu.schedule"] }
      )
    ).toEqual({ compatible: true })

    // Missing requires dependency
    expect(
      evaluatePluginCompatibility(
        { id: "ysu.library-seat", requires: { "ysu.provider": "^1.0.0" } },
        { scopeId: "zmu", installedPlugins: new Map([["zmu.provider", "1.0.0"]]) }
      )
    ).toEqual({
      compatible: false,
      reason: {
        kind: "missing-dependency",
        pluginId: "ysu.provider",
        requiredRange: "^1.0.0",
      },
    })

    // Missing injected host service (e.g. non-academic composition)
    expect(
      evaluatePluginCompatibility(
        { id: "academic.helper", inject: ["provider", "session"] },
        { scopeId: null, hasService: (name) => name === "ui" }
      )
    ).toEqual({
      compatible: false,
      reason: { kind: "missing-service", service: "provider" },
    })
  })
})
