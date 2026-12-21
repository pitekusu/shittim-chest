import * as matchers from "@testing-library/jest-dom/matchers";
import { expect } from "vitest";

// Vitest already declares the DOM assertions. Register their implementations for jsdom.
if (typeof window !== "undefined") {
  expect.extend(matchers);
}
