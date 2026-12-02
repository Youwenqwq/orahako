import { expect, it } from "vitest"
import { parseRouteLocation } from "../src/router"

it.each([
  ["ecard", "kindness.ecard"],
  ["epay", "kindness-epay"],
])("preserves the base path and parameters for the former %s semantic route", (old, route) => {
  expect(parseRouteLocation(`/app/?route=${old}&tab=history`)).toMatchObject({
    route,
    href: `/app/?route=${route}&tab=history`,
    params: { tab: "history" },
  })
})

it.each(["ecard", "epay"])("preserves page IDs and parameters for former %s page URLs", (id) => {
  expect(parseRouteLocation(`/?plugin=orahako.${id}&page=index&tab=history`)).toMatchObject({
    pluginId: `kindness.${id}`,
    pageId: "index",
    params: { tab: "history" },
    href: `/?plugin=kindness.${id}&page=index&tab=history`,
  })
})
