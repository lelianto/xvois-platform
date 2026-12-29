// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ModelChoice, ModelKeyForm } from "../../components/model-key-form";

afterEach(cleanup);

function setup(first: ModelChoice = { provider: "deepseek", model: "deepseek-flash" }, onSave = vi.fn()) {
  let latest = first;
  function Page() {
    const [choice, setChoice] = useState(first);
    latest = choice;
    return <ModelKeyForm choice={choice} onChoice={setChoice} onSave={onSave} />;
  }
  render(<Page />);
  return { onSave, choice: () => latest };
}

const choose = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save key" }));

describe("model key form", () => {
  it("offers every provider and starts each with its first model", () => {
    const { choice, onSave } = setup();
    for (const [name, model] of [
      ["Gemini", "gemini-3.8-flash"],
      ["OpenAI", "gpt-6-luna"],
      ["OpenRouter", "anthropic/claude-haiku-5.5"],
      ["Otari", "alibaba/qwen3.8-flash"],
    ] as const) {
      choose(name);
      expect(choice().model).toBe(model);
    }
    type("Otari API key", "otk_00000000");
    save();
    expect(onSave).toHaveBeenCalledWith("otk_00000000");
  });

  it("takes a model the visitor types, and asks for it before the key is saved", () => {
    const { choice, onSave } = setup();
    choose("Otari");
    choose("Other");
    type("Otari API key", "otk_00000000");
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/model/i);
    type("Model name", " alibaba/qwen3-32b ");
    save();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(choice()).toEqual({ provider: "otari", model: "alibaba/qwen3-32b" });
  });

  it("shows a typed model again, and forgets it with another provider", () => {
    const { choice } = setup({ provider: "openrouter", model: "vendor/small" });
    expect((screen.getByLabelText("Model name") as HTMLInputElement).value).toBe("vendor/small");
    choose("OpenAI");
    expect(screen.queryByLabelText("Model name")).toBeNull();
    expect(choice().model).toBe("gpt-6-luna");
  });

  it("offers no typed model where only the listed ones are known to work", () => {
    setup();
    expect(screen.queryByRole("radio", { name: "Other" })).toBeNull();
  });

  it("waits for the check of the key, says what is wrong, and empties the field when the key is good", async () => {
    let answer: (problem: string | null) => void = () => undefined;
    const check = vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve)));
    setup(undefined, check);
    const field = screen.getByLabelText("DeepSeek API key") as HTMLInputElement;
    type("DeepSeek API key", "made-up-key-000");
    save();
    const waiting = screen.getByRole("button", { name: "Checking key..." });
    fireEvent.click(waiting);
    expect(check).toHaveBeenCalledTimes(1);
    await act(async () => answer("DeepSeek did not accept this key."));
    expect(screen.getByRole("alert").textContent).toBe("DeepSeek did not accept this key.");
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("made-up-key-000");
    save();
    await act(async () => answer(null));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field.value).toBe("");
  });

  it("does not save a key of another provider", () => {
    const { onSave } = setup();
    type("DeepSeek API key", "otk_00000000");
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Choose Otari, then save it.");
  });
});
