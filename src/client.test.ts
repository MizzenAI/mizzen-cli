import { describe, expect, test } from "bun:test"
import { formatStructuredDetail } from "./client"
import { afterEach, spyOn, mock } from "bun:test"
import { ApiError, MizzenClient } from "./client"
import * as config from "./config"
import * as auth from "./auth"
import { ConfigSchema } from "./types/config"
describe("formatStructuredDetail", () => {
  test("renders option identity errors with their code and path", () => {
    expect(formatStructuredDetail({
      code: "INVALID_OPTION_ID",
      message: "New study guide options require UUID ids",
      path: "aiMetaInfo.studyGuideState.sections[0].items[0].options[1].id",
    })).toBe(
      "INVALID_OPTION_ID: New study guide options require UUID ids: at aiMetaInfo.studyGuideState.sections[0].items[0].options[1].id",
    )
  })

  test("prefers error_code over numeric HTTP status code", () => {
    expect(formatStructuredDetail({
      code: 400,
      type: "http_error",
      error_code: "RANKING_NEEDS_TWO_OPTIONS",
      message: "Q3: Add at least two options to rank.",
      path: "options",
    })).toBe(
      "RANKING_NEEDS_TWO_OPTIONS: Q3: Add at least two options to rank.: at options",
    )
  })

  test("does not prepend numeric HTTP status when error_code is absent", () => {
    expect(formatStructuredDetail({
      code: 404,
      type: "http_error",
      message: "Interview not found",
    })).toBe("Interview not found")
  })
})


afterEach(() => mock.restore())

test.each(["detail", "error"])("preserves structured %s fields on 409", async (envelope) => {
  spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
  spyOn(auth, "loadApiKey").mockReturnValue("test-key")
  const details = { code: "TRANSLATIONS_INCOMPLETE", message: "Translations missing", incomplete: { en: 2 }, languages: [] }
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ [envelope]: details }, { status: 409 }))
  try {
    await new MizzenClient().post("/interviews/study/publish")
    throw new Error("Expected ApiError")
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(409)
    expect((error as ApiError).code).toBe("TRANSLATIONS_INCOMPLETE")
    expect((error as ApiError).detail).toBe("TRANSLATIONS_INCOMPLETE: Translations missing")
    expect((error as ApiError).details).toEqual(details)
  }
})

test("extracts error_code and structured detail from backend-api http_exception_handler envelope", async () => {
  spyOn(config, "loadConfig").mockReturnValue(ConfigSchema.parse({}))
  spyOn(auth, "loadApiKey").mockReturnValue("test-key")
  const details = {
    code: 409,
    type: "http_error",
    error_code: "TRANSLATIONS_IN_PROGRESS",
    message: "Translation is still running. Retry publishing after completion.",
    languages: { en: { status: "running", done: 1, total: 3, failed_count: 0 } },
  }
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ error: details }, { status: 409 }))
  try {
    await new MizzenClient().post("/interviews/study/publish")
    throw new Error("Expected ApiError")
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(409)
    expect((error as ApiError).code).toBe("TRANSLATIONS_IN_PROGRESS")
    expect((error as ApiError).detail).toBe(
      "TRANSLATIONS_IN_PROGRESS: Translation is still running. Retry publishing after completion.",
    )
    expect((error as ApiError).details).toEqual(details)
  }
})
