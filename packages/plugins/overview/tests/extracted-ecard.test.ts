import { expect, it } from "vitest"
import { overviewLayoutStore } from "../src/store"

const oldId = "plugin:orahako.ecard:ecard-balance"
const newId = "plugin:kindness.ecard:kindness-ecard-balance"
const middle = { id: "plugin:other:summary", visible: true }

function migrate(items: { id: string; visible: boolean }[]) {
  const overviewLayout = { version: 1, profileVisible: false, items }
  return overviewLayoutStore.spec.persist!.migrate!({ overviewLayout }, 1).overviewLayout
}

it("moves an explicitly hidden legacy widget in place", () => {
  expect(migrate([{ id: oldId, visible: false }, middle])).toEqual({
    version: 1,
    profileVisible: false,
    items: [{ id: newId, visible: false }, middle],
  })
})

it("preserves the destination visibility and order when both IDs exist", () => {
  expect(
    migrate([{ id: oldId, visible: true }, middle, { id: newId, visible: false }]).items
  ).toEqual([middle, { id: newId, visible: false }])
})
