/**
 * EditSecurityGroupDialog.test.tsx — the default group's Name field is locked,
 * not falsely offered as renamable. Neutron refuses ANY update to the default
 * group that carries `name`, even an identical one (409
 * SecurityGroupDefaultAlreadyExists), while accepting a description-only patch.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TooltipProvider } from "@/components/ui/tooltip";
import { EditSecurityGroupDialog } from "./EditSecurityGroupDialog";

afterEach(cleanup);

describe("EditSecurityGroupDialog — the default group keeps its name", () => {
  it("locks the name for the default group and still allows the description", async () => {
    const onSubmit = vi.fn();
    render(
      <TooltipProvider>
        <EditSecurityGroupDialog
          open
          onClose={vi.fn()}
          onSubmit={onSubmit}
          target={{ id: "sg-d", name: "default", description: "Default security group", isDefault: true }}
        />
      </TooltipProvider>,
    );

    expect(screen.getByLabelText(/^Name/)).toBeDisabled();
    expect(screen.getByText("The default group’s name is fixed")).toBeTruthy();

    await userEvent.clear(screen.getByLabelText(/^Description/));
    await userEvent.type(screen.getByLabelText(/^Description/), "Project default");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).toHaveBeenCalledWith({ name: "default", description: "Project default" });
  });
});
