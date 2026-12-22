import { describe, expect, it } from "vitest"
import { parseWeekList } from "../src/protocol/jwxt"

describe("JWXT week list parsing", () => {
  it.each(["1-6周(单)", "1-6周（单周）", "1-6周(单周)", "1-6周单周"])(
    "filters odd weeks for %s",
    (weeks) => {
      expect(parseWeekList(weeks)).toEqual([1, 3, 5])
    }
  )

  it.each(["1-6周(双)", "1-6周（双周）", "1-6周(双周)", "1-6周双周"])(
    "filters even weeks for %s",
    (weeks) => {
      expect(parseWeekList(weeks)).toEqual([2, 4, 6])
    }
  )

  it("keeps plain ranges and comma-separated weeks unchanged", () => {
    expect(parseWeekList("第1-3周,5，7周")).toEqual([1, 2, 3, 5, 7])
  })
})
