// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Button } from "@/components/ui/button";

afterEach(cleanup);

it("renders a page part in a test", () => {
  render(<Button>Check now</Button>);
  expect(screen.getByRole("button", { name: "Check now" })).toBeTruthy();
});
