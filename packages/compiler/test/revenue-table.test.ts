import { describe, expect, it } from "vitest";
import { extractOffers } from "../src/index.js";

const table = (head: string, row: string) =>
  `<html><body><table><thead><tr>${head}</tr></thead><tbody><tr>${row}</tr></tbody></table></body></html>`;

describe("a table of what somebody earned", () => {
  it.each(["Revenue", "Total sales", "Earnings", "Pendapatan"])("is no price list: %s", (column) => {
    const html = table(`<th>Page</th><th>Visits</th><th>${column}</th>`, "<td>/blog</td><td>8,572</td><td>$5,306</td>");
    expect(extractOffers(html, "https://stats.example/").offers).toEqual([]);
  });

  it("still reads a price in a column with another name", () => {
    const html = table("<th>Plan</th><th>Monthly</th>", "<td>Team</td><td>$19</td>");
    expect(extractOffers(html, "https://stats.example/").offers.map(({ title }) => title)).toEqual(["Team"]);
  });
});
