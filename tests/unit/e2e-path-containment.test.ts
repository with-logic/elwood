/** Exercise whole-segment fixture path containment (PRD §12). */

import { resolve } from "node:path";
import { expect, test } from "vitest";
import { pathWithin } from "../helpers/path-containment.ts";

test.each([
  { relative: "home", contained: true },
  { relative: "home/project/config", contained: true },
  { relative: "home-other", contained: false },
  { relative: "elsewhere/home", contained: false },
])("fixture path containment for $relative is $contained", ({ relative, contained }) => {
  expect(pathWithin(resolve("home"), resolve(relative))).toBe(contained);
});
