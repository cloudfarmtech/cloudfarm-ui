/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  VERBS,
  typeLabel,
  pluralize,
  opTitle,
  propertyTitle,
  bulkTitle,
  confirmTitle,
  confirmVerbLabel,
  nothingDeletableTitle,
  nothingDeletableReason,
  beingDeletedTitle,
  bulkBeingDeletedTitle,
  stateReportTitle,
  propertyStateReportTitle,
  bulkStateReportTitle,
  submitVerbLabel,
  createErrorBody,
  MENU_HINT_SHORT,
} from "./copy";

/**
 * Every assertion here is a verbatim example of the notification grammar in
 * docs/UI-CONVENTIONS.md, "Notifications". If the convention moves, these move
 * with it.
 */
describe("notification copy — grammar", () => {
  describe("verb tense follows the lifecycle state", () => {
    it("conjugates create across all three states", () => {
      expect(opTitle("pending", { verb: VERBS.create, type: "servers", name: "web-prod-1" })).toBe(
        "Creating Instance web-prod-1",
      );
      expect(opTitle("success", { verb: VERBS.create, type: "servers", name: "web-prod-1" })).toBe(
        "Created Instance web-prod-1",
      );
      expect(opTitle("error", { verb: VERBS.create, type: "servers", name: "web-prod-1" })).toBe(
        "Failed to create Instance web-prod-1",
      );
    });

    it("keeps multi-word particles in both tenses (never 'Backuping')", () => {
      expect(VERBS.backup.gerund).toBe("Backing up");
      expect(VERBS.backup.past).toBe("Backed up");
      expect(VERBS.hardReboot.gerund).toBe("Hard rebooting");
      expect(VERBS.hardReboot.past).toBe("Hard rebooted");
    });
  });

  describe("resource type labels (the Type slot)", () => {
    it("maps slugs to singular Title-Case labels", () => {
      expect(typeLabel("servers")).toBe("Instance");
      expect(typeLabel("volumes")).toBe("Volume");
      expect(typeLabel("floating-ips")).toBe("Floating IP");
      expect(typeLabel("security-groups")).toBe("Security Group");
    });

    it("maps internal resource.type aliases too", () => {
      expect(typeLabel("server")).toBe("Instance");
      expect(typeLabel("volume")).toBe("Volume");
      expect(typeLabel("subnet")).toBe("Subnet");
    });

    it("Title-Cases an unknown key rather than failing", () => {
      expect(typeLabel("load-balancers")).toBe("Load Balancer");
      expect(typeLabel("some-new-thing")).toBe("Some New Thing");
    });

    it("still de-slugifies and acronym-maps a real slug (no space)", () => {
      // Not a TYPE_LABELS entry — exercises the fallback split-and-map path.
      expect(typeLabel("cool-vpn-thing")).toBe("Cool VPN Thing");
    });

    it("keeps the author's hyphen in a key that already contains a space", () => {
      // "self-signed certificate" is already words, not a slug — the internal
      // hyphen is a compound adjective, not a separator. Splitting on `-`
      // here would wrongly produce "Self Signed Certificate".
      expect(typeLabel("self-signed certificate")).toBe("Self-signed Certificate");
    });
  });

  describe("connectors (the connector slot — verb-specific preposition)", () => {
    it("assign … to …", () => {
      expect(
        opTitle("success", {
          verb: VERBS.assign,
          type: "floating-ips",
          name: "4.4.4.4",
          connector: "to",
          targetType: "servers",
          targetName: "web-1",
        }),
      ).toBe("Assigned Floating IP 4.4.4.4 to Instance web-1");
    });

    it("detach … from …", () => {
      expect(
        opTitle("success", {
          verb: VERBS.detach,
          type: "volumes",
          name: "vol-1",
          connector: "from",
          targetType: "servers",
          targetName: "web-1",
        }),
      ).toBe("Detached Volume vol-1 from Instance web-1");
    });

    it("derive … of …", () => {
      expect(
        opTitle("success", {
          verb: VERBS.create,
          type: "volume-snapshots",
          name: "snap-1",
          connector: "of",
          targetType: "volumes",
          targetName: "aaa-ddd",
        }),
      ).toBe("Created Volume Snapshot snap-1 of Volume aaa-ddd");
    });
  });

  describe("nameless resources", () => {
    it("omits the name and trails an ellipsis while pending (awaitingName)", () => {
      expect(
        opTitle("pending", { verb: VERBS.allocate, type: "floating-ips", awaitingName: true }),
      ).toBe("Allocating Floating IP…");
    });

    it("no ellipsis for an action that simply has no name slot", () => {
      expect(opTitle("pending", { verb: VERBS.delete, type: "volume-snapshots" })).toBe(
        "Deleting Volume Snapshot",
      );
    });

    it("fills the resolved value on success", () => {
      expect(opTitle("success", { verb: VERBS.allocate, type: "floating-ips", name: "4.4.4.4" })).toBe(
        "Allocated Floating IP 4.4.4.4",
      );
    });

    it("does not add an ellipsis when a target is present", () => {
      expect(
        opTitle("pending", {
          verb: VERBS.assign,
          type: "floating-ips",
          connector: "to",
          targetType: "servers",
          targetName: "web-1",
        }),
      ).toBe("Assigning Floating IP to Instance web-1");
    });
  });

  describe("property edits (special case)", () => {
    it("<Verb> <Property> on <Type> <Name>", () => {
      expect(
        propertyTitle("success", { verb: VERBS.update, property: "Tags", type: "servers", name: "web-1" }),
      ).toBe("Updated Tags on Instance web-1");
      expect(
        propertyTitle("success", { verb: VERBS.change, property: "Password", type: "servers", name: "web-1" }),
      ).toBe("Changed Password on Instance web-1");
      expect(
        propertyTitle("error", { verb: VERBS.update, property: "Metadata", type: "volumes", name: "data-01" }),
      ).toBe("Failed to update Metadata on Volume data-01");
    });
  });

  describe("bulk (special case)", () => {
    it("pluralises and counts", () => {
      expect(bulkTitle("pending", { verb: VERBS.delete, count: 5, type: "servers" })).toBe("Deleting 5 Instances");
      expect(bulkTitle("success", { verb: VERBS.delete, count: 5, type: "servers" })).toBe("Deleted 5 Instances");
      expect(bulkTitle("error", { verb: VERBS.delete, count: 5, type: "servers" })).toBe(
        "Failed to delete 5 Instances",
      );
    });

    it("partial success reads 'X of N'", () => {
      expect(bulkTitle("success", { verb: VERBS.delete, count: 5, type: "servers", succeeded: 3 })).toBe(
        "Deleted 3 of 5 Instances",
      );
    });

    it("full success ignores succeeded === count", () => {
      expect(bulkTitle("success", { verb: VERBS.delete, count: 5, type: "servers", succeeded: 5 })).toBe(
        "Deleted 5 Instances",
      );
    });

    it("words the object browser's upload drop, including a partial one", () => {
      // `file` is not a top-level type, so it takes the sub-resource path and
      // is Title-Cased from its own key — the same grammar every other bulk
      // toast uses. The shared lexicon owns the casing.
      expect(bulkTitle("pending", { verb: VERBS.upload, count: 3, type: "file" })).toBe(
        "Uploading 3 Files",
      );
      expect(bulkTitle("success", { verb: VERBS.upload, count: 3, type: "file" })).toBe(
        "Uploaded 3 Files",
      );
      expect(
        bulkTitle("success", { verb: VERBS.upload, count: 3, type: "file", succeeded: 2 }),
      ).toBe("Uploaded 2 of 3 Files");
      expect(bulkTitle("error", { verb: VERBS.upload, count: 3, type: "file" })).toBe(
        "Failed to upload 3 Files",
      );
    });
  });

  describe("pluralize", () => {
    it("naive +s covers the current label set", () => {
      expect(pluralize("Instance")).toBe("Instances");
      expect(pluralize("Floating IP")).toBe("Floating IPs");
      expect(pluralize("Security Group")).toBe("Security Groups");
    });
  });
});

describe("confirmTitle (imperative dialog title, Title Case)", () => {
  it("single → '<Verb> <Type>'", () => {
    expect(confirmTitle(VERBS.delete, "volume-snapshots")).toBe("Delete Volume Snapshot");
    expect(confirmTitle(VERBS.delete, "key-pairs")).toBe("Delete Key Pair");
  });
  it("bulk → '<Verb> <PluralType>'", () => {
    expect(confirmTitle(VERBS.delete, "volume-snapshots", 3)).toBe("Delete Volume Snapshots");
    expect(confirmTitle(VERBS.delete, "key-pairs", 2)).toBe("Delete Key Pairs");
  });
  it("non-delete verb + acronym label", () => {
    expect(confirmTitle(VERBS.disassociate, "floating-ips")).toBe("Disassociate Floating IP");
  });
});

describe("confirmVerbLabel (confirm-button label)", () => {
  it("single → capitalised base verb", () => {
    expect(confirmVerbLabel(VERBS.delete)).toBe("Delete");
    expect(confirmVerbLabel(VERBS.disassociate)).toBe("Disassociate");
  });
  it("bulk → '<Verb> <count>'", () => {
    expect(confirmVerbLabel(VERBS.delete, 3)).toBe("Delete 3");
  });
  it("a dismiss-word verb carries its type and keeps acronyms", () => {
    expect(confirmVerbLabel(VERBS.stop, 1, "servers")).toBe("Stop instance");
    expect(confirmVerbLabel(VERBS.cancel, 1, "floating-ips")).toBe("Cancel floating IP");
  });
});

describe("MENU_HINT_SHORT (lowercase fragments)", () => {
  it("holds all three hoisted menu-item hints verbatim", () => {
    expect(MENU_HINT_SHORT["sg-default-undeletable"]).toBe("the default group");
    expect(MENU_HINT_SHORT["flavor-disabled"]).toBe("disabled, can’t launch new instances");
    expect(MENU_HINT_SHORT["fip-forwards-ports"]).toBe("forwards ports");
  });

  it("every hint is a lowercase fragment — first character never upper-case", () => {
    // Inline disabled/blocker hints are lowercase fragments. Hoisting them here
    // is the guard that this casing cannot drift per config.
    for (const hint of Object.values(MENU_HINT_SHORT)) {
      expect(hint.charAt(0)).toBe(hint.charAt(0).toLowerCase());
      expect(hint).not.toMatch(/^[A-Z]/);
    }
  });
});

describe("nothingDeletableTitle (bulk-delete 'nothing eligible')", () => {
  it("is 'Couldn’t delete {N} {type}' with a sentence-case, count-aware type noun", () => {
    // Curly apostrophe; NOT verb-first (documented carve-out); type noun lowercased.
    expect(nothingDeletableTitle(3, "networks")).toBe("Couldn’t delete 3 networks");
    expect(nothingDeletableTitle(1, "networks")).toBe("Couldn’t delete 1 network");
    expect(nothingDeletableTitle(2, "security-groups")).toBe("Couldn’t delete 2 security groups");
    expect(nothingDeletableTitle(1, "images")).toBe("Couldn’t delete 1 image");
    expect(nothingDeletableTitle(4, "routers")).toBe("Couldn’t delete 4 routers");
  });
  it("keeps acronyms in the lowercased type noun", () => {
    expect(nothingDeletableTitle(2, "floating-ips")).toBe("Couldn’t delete 2 floating IPs");
  });
});

describe("beingDeletedTitle / bulkBeingDeletedTitle (async delete — accepted, not gone)", () => {
  it("leads with the quoted subject, not the verb (documented carve-out)", () => {
    expect(beingDeletedTitle("load-balancers", "edge-lb")).toBe(
      "Load Balancer “edge-lb” is being deleted",
    );
    expect(beingDeletedTitle("k8s", "prod-cluster")).toBe(
      "Kubernetes Cluster “prod-cluster” is being deleted",
    );
    expect(beingDeletedTitle("volume-snapshots", "db-01")).toBe(
      "Volume Snapshot “db-01” is being deleted",
    );
    expect(beingDeletedTitle("backups", "nightly-2026-08")).toBe(
      "Volume Backup “nightly-2026-08” is being deleted",
    );
  });

  it("keeps the Title-Case type label the past-tense titles use", () => {
    // The tense changes; the noun does not — a delete toast reads the same
    // whichever form it lands in.
    expect(beingDeletedTitle("Node Group", "workers-a")).toBe(
      "Node Group “workers-a” is being deleted",
    );
  });

  it("omits the name slot when there is none", () => {
    expect(beingDeletedTitle("load-balancers")).toBe("Load Balancer is being deleted");
  });

  it("pluralises for a bulk delete", () => {
    expect(bulkBeingDeletedTitle(5, "volume-snapshots")).toBe("5 Volume Snapshots are being deleted");
    expect(bulkBeingDeletedTitle(2, "load-balancers")).toBe("2 Load Balancers are being deleted");
  });

  it("names the accepted subset on a partial bulk delete", () => {
    expect(bulkBeingDeletedTitle(5, "volume-snapshots", 3)).toBe(
      "3 of 5 Volume Snapshots are being deleted",
    );
  });

  it("an all-accepted or all-rejected count is not phrased as a subset", () => {
    expect(bulkBeingDeletedTitle(5, "backups", 5)).toBe("5 Volume Backups are being deleted");
    expect(bulkBeingDeletedTitle(5, "backups", 0)).toBe("5 Volume Backups are being deleted");
  });
});

describe("stateReportTitle (accepted operations — the whole family, not just delete)", () => {
  it("reports the state for every accepted verb, leading with the quoted subject", () => {
    expect(stateReportTitle(VERBS.create, { type: "load-balancers", name: "edge-lb" })).toBe(
      "Load Balancer “edge-lb” is being created",
    );
    expect(stateReportTitle(VERBS.resize, { type: "k8s", name: "prod" })).toBe(
      "Kubernetes Cluster “prod” is being resized",
    );
    expect(stateReportTitle(VERBS.import, { type: "images", name: "ubuntu-24" })).toBe(
      "Image “ubuntu-24” is being imported",
    );
    expect(stateReportTitle(VERBS.add, { type: "Node Group", name: "gpu-pool" })).toBe(
      "Node Group “gpu-pool” is being added",
    );
    expect(stateReportTitle(VERBS.restore, { type: "volumes", name: "data-01" })).toBe(
      "Volume “data-01” is being restored",
    );
  });

  it("conjugates the multi-word and irregular verbs from the shared lexicon", () => {
    // The participle comes from `Verb.past`, so a particle verb never splits
    // wrong ("is being backing up") and an irregular is never regularised.
    expect(stateReportTitle(VERBS.backup, { type: "volumes", name: "data-01" })).toBe(
      "Volume “data-01” is being backed up",
    );
    expect(stateReportTitle(VERBS.forceDelete, { type: "volumes", name: "data-01" })).toBe(
      "Volume “data-01” is being force deleted",
    );
    expect(stateReportTitle(VERBS.rebuild, { type: "servers", name: "web-1" })).toBe(
      "Instance “web-1” is being rebuilt",
    );
    expect(stateReportTitle(VERBS.reset, { type: "servers", name: "web-1" })).toBe(
      "Instance “web-1” is being reset",
    );
  });

  it("carries the connector/target slot the action grammar uses", () => {
    expect(
      stateReportTitle(VERBS.assign, {
        type: "floating-ips",
        name: "10.0.0.5",
        connector: "to",
        targetType: "servers",
        targetName: "web-1",
      }),
    ).toBe("Floating IP “10.0.0.5” is being assigned to Instance web-1");
  });

  it("omits the name slot when there is none", () => {
    expect(stateReportTitle(VERBS.edit, { type: "Health Monitor" })).toBe(
      "Health Monitor is being edited",
    );
  });

  it("beingDeletedTitle is the delete member of the same family, unchanged", () => {
    expect(beingDeletedTitle("load-balancers", "edge-lb")).toBe(
      stateReportTitle(VERBS.delete, { type: "load-balancers", name: "edge-lb" }),
    );
    expect(bulkBeingDeletedTitle(5, "backups", 3)).toBe(
      bulkStateReportTitle(VERBS.delete, { count: 5, type: "backups", succeeded: 3 }),
    );
  });
});

describe("propertyStateReportTitle / bulkStateReportTitle", () => {
  it("reports a property edit as a state, keeping the `on <Type>` slot", () => {
    expect(
      propertyStateReportTitle(VERBS.resize, {
        property: "Control plane",
        type: "k8s",
        name: "prod",
      }),
    ).toBe("Control plane on Kubernetes Cluster “prod” is being resized");
    expect(
      propertyStateReportTitle(VERBS.edit, {
        property: "Tags",
        type: "load-balancers",
        name: "edge-lb",
      }),
    ).toBe("Tags on Load Balancer “edge-lb” is being edited");
  });

  it("pluralises a bulk state report and names an accepted subset", () => {
    expect(bulkStateReportTitle(VERBS.create, { count: 5, type: "servers" })).toBe(
      "5 Instances are being created",
    );
    expect(bulkStateReportTitle(VERBS.delete, { count: 5, type: "backups", succeeded: 3 })).toBe(
      "3 of 5 Volume Backups are being deleted",
    );
  });
});

describe("nothingDeletableReason (per-resource, consequence-naming, no service names)", () => {
  it("names the per-resource cause and how to make rows eligible", () => {
    expect(nothingDeletableReason("networks")).toBe(
      "All selected networks are in use. Clear their ports first.",
    );
    expect(nothingDeletableReason("routers")).toBe(
      "All selected routers still have interfaces or floating IPs. Clear those first.",
    );
    expect(nothingDeletableReason("security-groups")).toBe(
      "All selected groups are still attached to a port. Detach them first.",
    );
    expect(nothingDeletableReason("images")).toBe(
      "All selected images are protected. Unprotect them first.",
    );
    expect(nothingDeletableReason("instance-snapshots")).toBe(
      "All selected instance snapshots are protected or busy. Unprotect them, or wait for them to finish.",
    );
  });

  it("never leaks an API token / HTTP code", () => {
    for (const type of ["networks", "routers", "security-groups", "images", "instance-snapshots"]) {
      const r = nothingDeletableReason(type);
      expect(r).not.toMatch(/409|SecurityGroupInUse|HTTP|Neutron|Cinder|Glance/);
    }
  });

  it("falls back to a generic line for an unlisted type", () => {
    expect(nothingDeletableReason("widgets")).toBe(
      "None of the selected items can be deleted right now.",
    );
  });
});

describe("createErrorBody (create-error toast body)", () => {
  it("wraps the verbatim fault in the calm first-person-plural framing, curly apostrophe", () => {
    expect(createErrorBody("networks", "Quota exceeded.")).toBe(
      "We couldn’t create the network. Quota exceeded.",
    );
    expect(createErrorBody("routers", "Quota exceeded.")).toBe(
      "We couldn’t create the router. Quota exceeded.",
    );
    expect(createErrorBody("load-balancers", "Quota exceeded.")).toBe(
      "We couldn’t create the load balancer. Quota exceeded.",
    );
  });

  it("falls back to a calm same-voice line when the fault is empty/blank/undefined", () => {
    expect(createErrorBody("volumes", undefined)).toBe(
      "We couldn’t create the volume. Please try again.",
    );
    expect(createErrorBody("volumes", "")).toBe(
      "We couldn’t create the volume. Please try again.",
    );
    expect(createErrorBody("volumes", "   ")).toBe(
      "We couldn’t create the volume. Please try again.",
    );
  });

  it("lowercases the type label mid-sentence without flattening an acronym", () => {
    expect(createErrorBody("ports", "fault")).toBe("We couldn’t create the port. fault");
    expect(createErrorBody("security-groups", "fault")).toBe(
      "We couldn’t create the security group. fault",
    );
  });

  // "Kubernetes Cluster" is a proper noun, not an acronym — mid-sentence
  // lowering must keep "Kubernetes" capitalised ("the Kubernetes cluster",
  // never "the kubernetes cluster").
  it("keeps 'Kubernetes' capitalised mid-sentence — a proper noun, not an acronym", () => {
    expect(createErrorBody("k8s", "fault")).toBe("We couldn’t create the Kubernetes cluster. fault");
  });
});

describe("confirmTitle — multi-word verbs are Title Case", () => {
  it("capitalises every word of the verb, not just the first letter", () => {
    // Not "Hard reboot Instance".
    expect(confirmTitle(VERBS.hardReboot, "servers")).toBe("Hard Reboot Instance");
    expect(confirmTitle(VERBS.forceDelete, "volumes")).toBe("Force Delete Volume");
  });

  // AP style capitalises nouns/verbs/adjectives but leaves a preposition under
  // five letters lowercase — never the title's first word, which always keeps
  // its capital. So "fail over" renders "Fail over Load Balancer", not
  // "Fail Over Load Balancer".
  it("leaves a short preposition lowercase, except as the title's first word", () => {
    expect(confirmTitle(VERBS.failover, "load-balancers")).toBe("Fail over Load Balancer");
  });

  it("leaves the confirm BUTTON in sentence case", () => {
    // A button says "Hard reboot", not "Hard Reboot" — only the title is a title.
    expect(confirmVerbLabel(VERBS.hardReboot)).toBe("Hard reboot");
  });
});

describe("submitVerbLabel — the bare verb", () => {
  it("resolves an edit-class verb to 'Save', never 'Save changes'", () => {
    // The edit-dialog submit verb is "Save", not "Save changes".
    expect(submitVerbLabel(VERBS.edit)).toBe("Save");
    expect(submitVerbLabel({ base: "update", gerund: "Updating", past: "Updated" })).toBe("Save");
    expect(submitVerbLabel({ base: "configure", gerund: "Configuring", past: "Configured" })).toBe(
      "Save",
    );
    expect(submitVerbLabel({ base: "manage", gerund: "Managing", past: "Managed" })).toBe("Save");
  });

  it("is the bare verb for every other action — never verb + resource noun", () => {
    // "Create", not "Create backup"; "Add", not "Add listener".
    expect(submitVerbLabel(VERBS.create)).toBe("Create");
    expect(submitVerbLabel(VERBS.add)).toBe("Add");
    expect(submitVerbLabel(VERBS.import)).toBe("Import");
    expect(submitVerbLabel(VERBS.restore)).toBe("Restore");
  });

  it("never emits a noun after the verb, for any verb in the lexicon", () => {
    // Structural guard: a bare verb is the verb's own base, title-cased on the
    // first letter only — so no entry can smuggle a resource noun back in.
    for (const verb of Object.values(VERBS)) {
      const label = submitVerbLabel(verb);
      const expected =
        label === "Save" ? "Save" : verb.base.charAt(0).toUpperCase() + verb.base.slice(1);
      expect(label).toBe(expected);
    }
  });
});

describe("confirmTitle — sub-resource titles are sentence case", () => {
  it("lowercases the sub-resource noun, keeping the verb capitalised", () => {
    expect(confirmTitle(VERBS.remove, "address pair")).toBe("Remove address pair");
    expect(confirmTitle(VERBS.delete, "Listener")).toBe("Delete listener");
    expect(confirmTitle(VERBS.add, "Member")).toBe("Add member");
    expect(confirmTitle(VERBS.delete, "node group")).toBe("Delete node group");
    expect(confirmTitle(VERBS.remove, "Property")).toBe("Remove property");
    expect(confirmTitle(VERBS.delete, "Rule")).toBe("Delete rule");
    expect(confirmTitle(VERBS.add, "subnet")).toBe("Add subnet");
    expect(confirmTitle(VERBS.remove, "interface")).toBe("Remove interface");
    expect(confirmTitle(VERBS.add, "Static Route")).toBe("Add static route");
    expect(confirmTitle(VERBS.edit, "External Gateway")).toBe("Edit external gateway");
    expect(confirmTitle(VERBS.create, "volume-transfers")).toBe("Create transfer");
    expect(confirmTitle(VERBS.edit, "tags")).toBe("Edit tags");
    expect(confirmTitle(VERBS.add, "metadata")).toBe("Add metadata");
  });

  it("keeps an initialism capitalised inside the sentence-case title", () => {
    expect(confirmTitle(VERBS.remove, "fixed IP")).toBe("Remove fixed IP");
    expect(confirmTitle(VERBS.delete, "L7 Policy")).toBe("Delete L7 policy");
  });

  it("pluralises a bulk sub-resource title in sentence case too", () => {
    expect(confirmTitle(VERBS.delete, "Listener", 3)).toBe("Delete listeners");
    expect(confirmTitle(VERBS.remove, "fixed IP", 2)).toBe("Remove fixed IPs");
  });

  it("keeps a multi-word verb sentence case on a sub-resource", () => {
    expect(confirmTitle(VERBS.forceDelete, "Member")).toBe("Force delete member");
  });

  it("leaves TOP-LEVEL resource confirms Title Case — sentence case is for sub-resources only", () => {
    // A top-level resource confirm keeps the Title-Case grammar.
    expect(confirmTitle(VERBS.delete, "networks")).toBe("Delete Network");
    expect(confirmTitle(VERBS.delete, "networks", 6)).toBe("Delete Networks");
    expect(confirmTitle(VERBS.delete, "port")).toBe("Delete Port");
    expect(confirmTitle(VERBS.detach, "volumes")).toBe("Detach Volume");
    expect(confirmTitle(VERBS.view, "flavors")).toBe("View Flavor");
    expect(confirmTitle(VERBS.delete, "access-keys")).toBe("Delete Access Key");
    expect(confirmTitle(VERBS.delete, "k8s")).toBe("Delete Kubernetes Cluster");
  });
});

describe("confirmTitle — casing follows the SLOT, not the noun's tier", () => {
  // A volume / instance snapshot / volume-snapshot / backup is ALSO a real
  // top-level resource (its own list route keeps Title Case, pinned above) —
  // but the SAME object shown nested inside another resource's own detail page
  // is a distinct sub-resource slot, and that slot is sentence case. The sites:
  // server-detail-dialogs.tsx's Detach volume / Delete instance snapshot, and
  // volumes-detail's Snapshot/Backup row deletes.
  it("an attached volume, detached from an instance's OWN detail page, is sentence case", () => {
    expect(confirmTitle(VERBS.detach, "attached-volume")).toBe("Detach volume");
  });

  it("an instance snapshot, deleted from the instance's OWN Snapshots section, is sentence case", () => {
    expect(confirmTitle(VERBS.delete, "instance-snapshot")).toBe("Delete instance snapshot");
  });

  it("a volume's own snapshot row (volumes-detail), deleted nested, is sentence case", () => {
    expect(confirmTitle(VERBS.delete, "volume-snapshot")).toBe("Delete volume snapshot");
  });

  it("a volume's own backup row (volumes-detail), deleted nested, is sentence case", () => {
    expect(confirmTitle(VERBS.delete, "volume-backup")).toBe("Delete volume backup");
  });

  it("a database instance's own backup row (databases-detail), deleted nested, is sentence case", () => {
    // A Trove backup is NOT a volume backup: `database-backup` is its own
    // SUB_TYPE_LABELS key, so it keeps the bare noun (and its sentence case)
    // while `backups`/`volume-backup` carry the "Volume Backup" name.
    expect(confirmTitle(VERBS.delete, "database-backup")).toBe("Delete backup");
  });

  it("the SAME nouns still read Title Case from their own top-level list — the slot, not the noun, changed", () => {
    expect(confirmTitle(VERBS.detach, "volumes")).toBe("Detach Volume");
    expect(confirmTitle(VERBS.delete, "instance-snapshots")).toBe("Delete Instance Snapshot");
    expect(confirmTitle(VERBS.delete, "volume-snapshots")).toBe("Delete Volume Snapshot");
    expect(confirmTitle(VERBS.delete, "backups")).toBe("Delete Volume Backup");
  });

  // The same slot rule applies to the instance detail page's Disassociate
  // Floating IP confirm.
  it("an attached floating IP, disassociated from an instance's OWN detail page, is sentence case", () => {
    expect(confirmTitle(VERBS.disassociate, "attached-floating-ip")).toBe("Disassociate floating IP");
  });

  it("the same noun still reads Title Case from its own top-level list", () => {
    expect(confirmTitle(VERBS.disassociate, "floating-ips")).toBe("Disassociate Floating IP");
  });
});

/**
 * Without a cap, a 1000-character name would run the toast title for its full
 * length and push the verbatim backend fault out of view — on every surface,
 * because every surface reads its title from here. ONE contract test at the
 * shared owner (CONTRIBUTING.md, "Verification").
 *
 * The cap is 255 — the maximum name Cinder/Nova/Neutron accept — so a name the API
 * would have taken is never abbreviated, and the title stays the place the user
 * identifies which resource failed. End-truncation with a single `…`; middle
 * truncation is reserved for the DetailHeader title (TABLE-CONTRACT.md).
 */
describe("title name slots clip an over-long name", () => {
  const NAME_MAX = 255;
  const huge = "a".repeat(1000);
  const atCap = "b".repeat(255);

  it("clips a 1000-character name in an ERROR title so the fault below stays in view", () => {
    const title = opTitle("error", { verb: VERBS.create, type: "volumes", name: huge });
    expect(title).toBe(`Failed to create Volume ${"a".repeat(NAME_MAX)}…`);
    // The title is bounded: verb + type + 255 + the ellipsis, not 1000+.
    expect(title.length).toBeLessThan(300);
  });

  it("clips in the pending and success states too — not just the failure path", () => {
    expect(opTitle("pending", { verb: VERBS.create, type: "volumes", name: huge })).toBe(
      `Creating Volume ${"a".repeat(NAME_MAX)}…`,
    );
    expect(opTitle("success", { verb: VERBS.create, type: "volumes", name: huge })).toBe(
      `Created Volume ${"a".repeat(NAME_MAX)}…`,
    );
  });

  it("leaves a 255-character name — the API's own maximum — fully intact", () => {
    expect(opTitle("error", { verb: VERBS.create, type: "security-groups", name: atCap })).toBe(
      `Failed to create Security Group ${atCap}`,
    );
    expect(opTitle("error", { verb: VERBS.create, type: "volumes", name: atCap })).not.toContain("…");
  });

  it("leaves an ordinary short name unchanged", () => {
    expect(opTitle("success", { verb: VERBS.create, type: "servers", name: "web-prod-1" })).toBe(
      "Created Instance web-prod-1",
    );
  });

  it("leaves an empty or whitespace-only name unclipped", () => {
    expect(opTitle("pending", { verb: VERBS.delete, type: "volume-snapshots", name: "" })).toBe(
      "Deleting Volume Snapshot",
    );
    expect(opTitle("pending", { verb: VERBS.delete, type: "volume-snapshots" })).toBe(
      "Deleting Volume Snapshot",
    );
    // A whitespace-only name is NOT trimmed away — several surfaces deliberately
    // create unnamed resources and this must not change.
    expect(opTitle("success", { verb: VERBS.create, type: "volumes", name: "   " })).toBe(
      `Created Volume ${"   "}`,
    );
  });

  it("clips the TARGET-name slot as well", () => {
    expect(
      opTitle("error", {
        verb: VERBS.attach,
        type: "volumes",
        name: "data-01",
        connector: "to",
        targetType: "servers",
        targetName: huge,
      }),
    ).toBe(`Failed to attach Volume data-01 to Instance ${"a".repeat(NAME_MAX)}…`);
  });

  it("clips inside the quoted state-report form, keeping the quoting grammar", () => {
    expect(stateReportTitle(VERBS.create, { type: "load-balancers", name: huge })).toBe(
      `Load Balancer “${"a".repeat(NAME_MAX)}…” is being created`,
    );
    expect(stateReportTitle(VERBS.create, { type: "load-balancers", name: "edge-lb" })).toBe(
      "Load Balancer “edge-lb” is being created",
    );
  });

  it("clips the property-edit forms too", () => {
    expect(
      propertyTitle("error", { verb: VERBS.update, property: "Tags", type: "servers", name: huge }),
    ).toBe(`Failed to update Tags on Instance ${"a".repeat(NAME_MAX)}…`);
    expect(
      propertyStateReportTitle(VERBS.resize, { property: "Control plane", type: "k8s", name: huge }),
    ).toBe(`Control plane on Kubernetes Cluster “${"a".repeat(NAME_MAX)}…” is being resized`);
  });

  it("counts code points, so an emoji name is never cut mid-surrogate-pair", () => {
    const emoji = "🌊".repeat(300);
    const title = opTitle("error", { verb: VERBS.create, type: "volumes", name: emoji });
    expect(title).toBe(`Failed to create Volume ${"🌊".repeat(NAME_MAX)}…`);
    expect(title).not.toContain("�");
  });
});
