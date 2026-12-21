import { defineBundle } from "@orahako/sdk"

const ACADEMIC_NATIVE_CAPABILITIES = [
  "reminders.classes@1",
  "calendar.sync@1",
  "widgets.schedule@1",
  "widgets.exam@1",
] as const

export const academicBundle = defineBundle({
  id: "orahako.bundle.academic",
  defaults: { landing: "overview" },
  nativeCapabilities: {
    android: [...ACADEMIC_NATIVE_CAPABILITIES],
    harmony: [...ACADEMIC_NATIVE_CAPABILITIES],
  },
  plugins: [
    { id: "orahako.runtime.provider-registry", protected: true },
    { id: "orahako.runtime.session", protected: true },
    { id: "orahako.runtime.provider", protected: true },
    { id: "orahako.runtime.query", protected: true },
    { id: "orahako.runtime.notifications", protected: true },
    { id: "orahako.runtime.provider-support", protected: true },
    { id: "orahako.auth-ui", protected: true },
    { id: "orahako.mfa", protected: true },
    { id: "orahako.demo.provider" },
    { id: "orahako.onboarding" },
    { id: "orahako.notifications", protected: true },
    { id: "orahako.overview" },
    { id: "orahako.schedule" },
    { id: "orahako.free-rooms" },
    { id: "orahako.school-schedule" },
    { id: "orahako.grades" },
    { id: "orahako.exams" },
    { id: "orahako.makeup-exams" },
    { id: "orahako.student-info" },
    { id: "orahako.training-plan" },
    { id: "orahako.evaluation" },
  ],
})
