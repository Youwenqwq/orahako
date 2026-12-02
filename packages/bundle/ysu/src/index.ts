import { defineBundle } from "@orahako/sdk"
import identity from "./identity.json"

const schoolId = "ysu"

export const ysuBundle = defineBundle({
  id: "orahako.bundle.ysu",
  identity,
  market: {
    indexUrl: "https://orahako.welain.com/api/plugins",
  },
  defaults: { schoolId },
  plugins: [
    { id: "ysu.provider", protected: true },
  ],
  patches: [
    { id: "orahako.runtime.session", config: { defaultSchoolId: schoolId }, protected: true },
    { id: "orahako.runtime.provider", config: { defaultSchoolId: schoolId }, protected: true },
  ],
})
