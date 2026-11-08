import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { TagField, TAG_MAX, TAG_MAX_LENGTH, type TagFieldProps } from "./tag-field";

/**
 * ONE pattern contract test for the tag editor — not one per consumer. Several
 * surfaces mount this component; the rules are the component's, so they are
 * proved once, here.
 */

/**
 * The harness is the NAIVE call-site shape on purpose:
 * `onAdd: (t) => setTags(tags.concat(t))`, appending to the list captured at
 * this render. Every real call site is written this way, and it is precisely
 * what a multi-tag commit breaks if the component fires its `onAdd`s inside
 * one tick. Do not "fix" it to functional setState — that would test a weaker
 * component contract than the one call sites rely on.
 */
function Harness({ initial = [], ...props }: { initial?: string[] } & Partial<TagFieldProps>) {
  const [tags, setTags] = React.useState<string[]>(initial);
  return (
    <TagField
      id="t"
      tags={tags}
      onAdd={(t) => setTags(tags.concat(t))}
      onRemove={(t) => setTags(tags.filter((x) => x !== t))}
      {...props}
    />
  );
}

const input = () => screen.getByRole("textbox");
const chips = () =>
  screen
    .queryAllByRole("button", { name: /^Remove / })
    .map((b) => b.getAttribute("aria-label")!.replace(/^Remove /, ""));

function type(value: string) {
  fireEvent.change(input(), { target: { value } });
}

describe("TagField — commit keys", () => {
  it("commits on Enter", async () => {
    render(<Harness rules="tag" />);
    type("web");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(chips()).toEqual(["web"]));
  });

  it("commits on a comma under rules=\"tag\"", async () => {
    render(<Harness rules="tag" />);
    type("web");
    fireEvent.keyDown(input(), { key: "," });
    await waitFor(() => expect(chips()).toEqual(["web"]));
  });

  it("does NOT treat a comma as a commit key under rules=\"plain\"", async () => {
    render(<Harness rules="plain" />);
    type("10.0.0.0/8");
    fireEvent.keyDown(input(), { key: "," });
    expect(chips()).toEqual([]);
    expect(input()).toHaveValue("10.0.0.0/8");
  });

  it("commits a VALID draft on blur", async () => {
    render(<Harness rules="tag" />);
    type("web");
    fireEvent.blur(input());
    await waitFor(() => expect(chips()).toEqual(["web"]));
  });

  it("a whitespace-only draft commits nothing and is not an error", async () => {
    render(<Harness rules="tag" />);
    type("   ");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(input()).toHaveValue(""));
    expect(chips()).toEqual([]);
    expect(screen.queryByText(/can’t|must be|already/)).not.toBeInTheDocument();
  });
});

describe("TagField — one onAdd per tag, one per tick", () => {
  it("a pasted \"web, prod, eu\" yields THREE chips", async () => {
    // What this guards: three onAdd calls inside one event let React
    // batch them, every call appends to the SAME captured list, and the last
    // one wins — the paste arrives as "eu". Assert the final list, never the
    // call count: a component that fires three times and still lands one chip
    // passes a call-count assertion and fails the operator.
    render(<Harness rules="tag" />);
    type("web, prod, eu");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(chips()).toEqual(["web", "prod", "eu"]));
  });

  it("a real paste event carrying commas yields three chips", async () => {
    render(<Harness rules="tag" />);
    fireEvent.paste(input(), {
      clipboardData: { getData: () => "web, prod, eu" },
    });
    await waitFor(() => expect(chips()).toEqual(["web", "prod", "eu"]));
  });

  it("appends a multi-tag commit to tags that are already there", async () => {
    render(<Harness rules="tag" initial={["existing"]} />);
    type("web, prod");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(chips()).toEqual(["existing", "web", "prod"]));
  });

  it("ignores empty parts — a trailing comma commits no blank chip", async () => {
    render(<Harness rules="tag" />);
    type("web, , prod,");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(chips()).toEqual(["web", "prod"]));
  });
});

describe("TagField — a rejected draft keeps its text", () => {
  it("refuses a duplicate and keeps the text in the field", async () => {
    render(<Harness rules="tag" initial={["web"]} />);
    type("web");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(await screen.findByText("That tag is already in the list.")).toBeInTheDocument();
    expect(input()).toHaveValue("web");
    expect(chips()).toEqual(["web"]);
  });

  it("refuses a slash and keeps the text in the field", async () => {
    render(<Harness rules="tag" />);
    type("we/b");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(await screen.findByText("A tag can’t contain a slash.")).toBeInTheDocument();
    expect(input()).toHaveValue("we/b");
    expect(chips()).toEqual([]);
  });

  it(`refuses a draft over ${TAG_MAX_LENGTH} characters and keeps the text`, async () => {
    render(<Harness rules="tag" />);
    const long = "x".repeat(TAG_MAX_LENGTH + 1);
    type(long);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(
      await screen.findByText(`A tag must be 1–${TAG_MAX_LENGTH} characters.`),
    ).toBeInTheDocument();
    expect(input()).toHaveValue(long);
    expect(chips()).toEqual([]);
  });

  it(`accepts a draft of exactly ${TAG_MAX_LENGTH} characters`, async () => {
    render(<Harness rules="tag" />);
    const edge = "x".repeat(TAG_MAX_LENGTH);
    type(edge);
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(chips()).toEqual([edge]));
  });

  it("blur REFUSES an invalid draft rather than silently committing it", async () => {
    // A commit that trimmed, fired and cleared unconditionally would let
    // tabbing out of a bad draft commit it and clear the evidence.
    render(<Harness rules="tag" />);
    type("we/b");
    fireEvent.blur(input());
    expect(await screen.findByText("A tag can’t contain a slash.")).toBeInTheDocument();
    expect(chips()).toEqual([]);
    expect(input()).toHaveValue("we/b");
  });

  it("commits the valid prefix and keeps the first failing part and everything after it", async () => {
    render(<Harness rules="tag" />);
    type("web, we/b, eu");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(chips()).toEqual(["web"]));
    expect(input()).toHaveValue(" we/b, eu");
    expect(screen.getByText("A tag can’t contain a slash.")).toBeInTheDocument();
  });

  it("clears the refusal as the draft is corrected, live from the next character", async () => {
    render(<Harness rules="tag" />);
    type("we/b");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(await screen.findByText("A tag can’t contain a slash.")).toBeInTheDocument();
    type("web");
    expect(screen.queryByText("A tag can’t contain a slash.")).not.toBeInTheDocument();
  });

  it("rules=\"plain\" accepts a slash — a CIDR is not a tag", async () => {
    render(<Harness rules="plain" />);
    type("10.0.0.0/8");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(chips()).toEqual(["10.0.0.0/8"]));
  });

  it("rules=\"plain\" still refuses a duplicate — chips are keyed by their own text", async () => {
    render(<Harness rules="plain" initial={["10.0.0.0/8"]} />);
    type("10.0.0.0/8");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(await screen.findByText("That tag is already in the list.")).toBeInTheDocument();
    expect(chips()).toEqual(["10.0.0.0/8"]);
  });

  it("a `validate` override replaces the character rules, keeping the duplicate refusal", async () => {
    // Glance caps an image tag at 255 characters and constrains nothing else
    // (upstream source; not observed), so the default rules would refuse
    // `ui/test:tag.v1`, which the service accepts.
    render(<Harness rules="tag" validate={() => null} />);
    type("ui/test:tag.v1");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(chips()).toEqual(["ui/test:tag.v1"]));
  });
});

describe("TagField — Backspace", () => {
  it("removes the last chip when the draft is empty", async () => {
    render(<Harness rules="tag" initial={["web", "prod"]} />);
    fireEvent.keyDown(input(), { key: "Backspace" });
    await waitFor(() => expect(chips()).toEqual(["web"]));
  });

  it("does NOT remove a chip while the draft has text", () => {
    render(<Harness rules="tag" initial={["web", "prod"]} />);
    type("e");
    fireEvent.keyDown(input(), { key: "Backspace" });
    expect(chips()).toEqual(["web", "prod"]);
  });
});

describe("TagField — at cap is a HINT, not an error", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);

  it("disables the input at the cap and reads \"Limit reached\"", () => {
    render(<Harness rules="tag" initial={many(TAG_MAX)} />);
    expect(input()).toBeDisabled();
    expect(input()).toHaveAttribute("placeholder", "Limit reached");
  });

  it("the at-cap message is hint-tier, not the danger tier a refusal earns", () => {
    render(<Harness rules="tag" initial={many(TAG_MAX)} />);
    const msg = screen.getByText(`Limit reached — at most ${TAG_MAX} tags.`);
    // Nothing was rejected, so the frame carries no danger state either.
    expect(msg.className).toMatch(/messageHint/);
    expect(msg.className).not.toMatch(/messageError/);
    expect(input()).not.toHaveAttribute("aria-invalid");
  });

  it("`reserved` counts toward the cap — a bulk dialog refuses the 51st chip in the field", () => {
    // The sole target already carries 48 tags; two queued chips reach 50.
    render(<Harness rules="tag" initial={many(2)} reserved={TAG_MAX - 2} />);
    expect(input()).toBeDisabled();
    expect(screen.getByText(`${TAG_MAX} / ${TAG_MAX}`)).toBeInTheDocument();
  });

  it("shows the n / max counter only within ten of the cap", () => {
    const { unmount } = render(<Harness rules="tag" initial={many(TAG_MAX - 11)} />);
    expect(screen.queryByText(/\/ 50$/)).not.toBeInTheDocument();
    unmount();
    render(<Harness rules="tag" initial={many(TAG_MAX - 10)} />);
    expect(screen.getByText(`${TAG_MAX - 10} / ${TAG_MAX}`)).toBeInTheDocument();
  });

  it("refuses the part that would cross the cap and keeps it in the field", async () => {
    render(<Harness rules="tag" initial={many(TAG_MAX - 1)} />);
    // One slot left, two tags offered.
    type("a,b");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(input()).toHaveValue("b"));
    expect(chips()).toHaveLength(TAG_MAX);
  });

  it("no cap at all under rules=\"plain\"", () => {
    render(<Harness rules="plain" initial={many(TAG_MAX + 5)} />);
    expect(input()).not.toBeDisabled();
  });

  it("`max` overrides the ruleset default", () => {
    render(<Harness rules="tag" max={2} initial={["a", "b"]} />);
    expect(input()).toBeDisabled();
    expect(screen.getByText("Limit reached — at most 2 tags.")).toBeInTheDocument();
  });

  it("renders capNote beside the cap message", () => {
    render(<Harness rules="tag" max={1} initial={["a"]} capNote="web-01 already has 49." />);
    expect(screen.getByText(/web-01 already has 49\./)).toBeInTheDocument();
  });
});

describe("TagField — caller-supplied form error", () => {
  it("outranks the draft's own message and marks the frame invalid", () => {
    render(<Harness rules="tag" error="We couldn’t save the tags." />);
    expect(screen.getByText("We couldn’t save the tags.")).toBeInTheDocument();
    expect(input()).toHaveAttribute("aria-invalid", "true");
  });

  it("`invalid` marks the frame without supplying a message", () => {
    render(<Harness rules="tag" invalid />);
    expect(input()).toHaveAttribute("aria-invalid", "true");
  });
});

describe("TagField — accessibility", () => {
  it("takes the field's id, so a <label htmlFor> reaches the input", () => {
    render(
      <>
        <label htmlFor="t">Tags</label>
        <Harness rules="tag" />
      </>,
    );
    expect(screen.getByLabelText("Tags")).toBe(input());
  });

  it("every chip's remove button carries an accessible name naming the tag", () => {
    render(<Harness rules="tag" initial={["web"]} />);
    expect(screen.getByRole("button", { name: "Remove web" })).toBeInTheDocument();
  });

  it("the message is wired to the input with aria-describedby", async () => {
    render(<Harness rules="tag" />);
    type("we/b");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(input()).toHaveAttribute("aria-describedby", "t-msg"));
    expect(screen.getByText("A tag can’t contain a slash.")).toHaveAttribute("id", "t-msg");
  });

  it("a disabled field drops the chips' remove affordance", () => {
    render(<Harness rules="tag" initial={["web"]} disabled />);
    expect(screen.queryByRole("button", { name: "Remove web" })).not.toBeInTheDocument();
    expect(input()).toBeDisabled();
  });
});

describe("TagField — constants", () => {
  it("keeps Nova's limits, which the fan-out's per-instance cap also imports", () => {
    expect(TAG_MAX_LENGTH).toBe(60);
    expect(TAG_MAX).toBe(50);
  });

  it("fires onAdd once per committed tag", async () => {
    const onAdd = vi.fn();
    render(<TagField id="t" tags={[]} rules="tag" onAdd={onAdd} />);
    type("web, prod");
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(2));
    expect(onAdd).toHaveBeenNthCalledWith(1, "web");
    expect(onAdd).toHaveBeenNthCalledWith(2, "prod");
  });
});
