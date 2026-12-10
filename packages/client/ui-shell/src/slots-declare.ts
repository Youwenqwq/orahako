import "@orahako/sdk"

declare module "@orahako/sdk" {
  interface SlotMap {
    "settings.appearance": { kind: "list"; owner: Record<string, never> }
  }
}
