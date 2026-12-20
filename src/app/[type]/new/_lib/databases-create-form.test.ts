/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  validateDatabaseCreate,
  hostApplies,
  schemaNameHint,
  userNameHint,
  type DatabaseCreateForm,
} from "./databases-create-form";
import { isValidCidr } from "@/lib/validation/field-rules";
import { TROVE_MAX_VOLUME_GB } from "@/lib/openstack/trove-limits";

function form(over: Partial<DatabaseCreateForm> = {}): DatabaseCreateForm {
  return {
    name: "appdb-prod",
    datastore: "MariaDB",
    version: "11.4",
    flavorStrId: "f-1",
    volume: "20",
    network: "app-net",
    cidrs: [],
    newCidr: "",
    schema: "appdb",
    user: "appdb_app",
    host: "%",
    // 8+ characters: the minimum password length.
    password: "s3cret-pw",
    group: "",
    az: "fra1-a",
    ...over,
  };
}

describe("validateDatabaseCreate — a complete form", () => {
  it("reports nothing when every required input is present", () => {
    expect(validateDatabaseCreate(form(), true).count).toBe(0);
  });
});

describe("name", () => {
  it("requires a name", () => {
    expect(validateDatabaseCreate(form({ name: "  " }), true).fields.name).toBe("Name is required");
  });
  it("caps at 255 characters", () => {
    expect(validateDatabaseCreate(form({ name: "a".repeat(256) }), true).fields.name).toBe(
      "Name cannot be longer than 255 characters",
    );
  });
  it("requires at least one alphanumeric anywhere — spaces and unicode alone are not enough", () => {
    expect(validateDatabaseCreate(form({ name: "—— ——" }), true).fields.name).toBe(
      "Name must contain at least one letter or number",
    );
  });
  it("accepts a name with spaces and unicode as long as one alphanumeric is present", () => {
    expect(validateDatabaseCreate(form({ name: "订单 db 1" }), true).fields.name).toBeUndefined();
  });
  // A Latin-only `/[a-z0-9]/i` rule would refuse a name in a non-Latin script
  // alone at the CLIENT, although Trove creates it (202).
  it.each([["тест-ру"], ["日本語"], ["订单"]])("accepts %s, which the backend creates", (n) => {
    expect(validateDatabaseCreate(form({ name: n }), true).fields.name).toBeUndefined();
  });
  // An emoji name comes back as an opaque Trove 500 with an incident id, because
  // the backing column is utf8mb3.
  it("refuses an emoji before it can become a 500", () => {
    expect(validateDatabaseCreate(form({ name: "vt-🚀" }), true).fields.name).toBe(
      "Name can’t contain emoji or other 4-byte characters",
    );
  });
  it("keeps a BMP symbol, which is 3 bytes and reaches the backend fine", () => {
    expect(validateDatabaseCreate(form({ name: "vt-❤" }), true).fields.name).toBeUndefined();
  });
});

describe("volume bounds — the backend refuses an oversized volume, so the form catches it", () => {
  it.each([["0"], ["101"], ["-1"], ["999999999"]])("rejects %s as out of range", (v) => {
    expect(validateDatabaseCreate(form({ volume: v }), true).fields.volume).toBe(
      "Volume size must be between 1 and 100",
    );
  });
  // A fraction like `1.5` sits INSIDE the range, so the range check alone passes
  // it — and the client would then truncate it to 1 and build a 1 GB instance.
  it.each([["1.5"], ["0.5"], ["abc"], ["1e3"], ["0x10"]])(
    "rejects %s as not a whole number",
    (v) => {
      expect(validateDatabaseCreate(form({ volume: v }), true).fields.volume).toBe(
        "Volume size must be an integer",
      );
    },
  );
  it("reports an empty volume as required, not as out of range", () => {
    expect(validateDatabaseCreate(form({ volume: "" }), true).fields.volume).toBe(
      "Volume size is required",
    );
  });
  // Notation, not value: `2.0` IS the integer 2 and Trove takes it, so
  // refusing it would be a client rule stricter than the backend.
  it.each([["1"], ["100"], ["2.0"], [" 20 "]])("accepts %s", (v) => {
    expect(validateDatabaseCreate(form({ volume: v }), true).fields.volume).toBeUndefined();
  });
});

describe("network — the two distinct messages", () => {
  it("asks the user to choose when networks exist", () => {
    expect(validateDatabaseCreate(form({ network: "" }), true).fields.network).toBe(
      "Select a network",
    );
  });
  it("states the precondition when none can host a database", () => {
    expect(validateDatabaseCreate(form({ network: "" }), false).fields.network).toBe(
      "This project has no network that can host a database",
    );
  });
});

describe("credentials — the only credential path, so all of it is required", () => {
  it("requires user, password and database", () => {
    const r = validateDatabaseCreate(form({ user: " ", password: "", schema: "  " }), true);
    expect(r.fields.user).toBe("User is required");
    expect(r.fields.password).toBe("Password is required");
    expect(r.fields.schema).toBe("Database is required");
  });

  it("requires host for MariaDB", () => {
    expect(validateDatabaseCreate(form({ host: "" }), true).fields.host).toBe("Host is required");
  });

  // The guest agent refuses a longer name after the API has answered 202, so the
  // account would never appear. The limit is the engine's own.
  it("caps User at 16 for MySQL and MariaDB", () => {
    for (const datastore of ["MySQL", "MariaDB"]) {
      expect(validateDatabaseCreate(form({ datastore, user: "u".repeat(17) }), true).fields.user).toBe(
        "User must be 16 characters or fewer",
      );
      expect(validateDatabaseCreate(form({ datastore, user: "u".repeat(16) }), true).fields.user).toBeUndefined();
    }
  });
  it("caps User at 63 for PostgreSQL", () => {
    const pg = { datastore: "PostgreSQL", host: "" };
    expect(validateDatabaseCreate(form({ ...pg, user: "u".repeat(17) }), true).fields.user).toBeUndefined();
    expect(validateDatabaseCreate(form({ ...pg, user: "u".repeat(63) }), true).fields.user).toBeUndefined();
    expect(validateDatabaseCreate(form({ ...pg, user: "u".repeat(64) }), true).fields.user).toBe(
      "User must be 63 characters or fewer",
    );
  });
  it("keeps 32 for a datastore it does not recognise", () => {
    expect(validateDatabaseCreate(form({ datastore: "Redis", user: "u".repeat(33) }), true).fields.user).toBe(
      "User must be 32 characters or fewer",
    );
    expect(validateDatabaseCreate(form({ datastore: "Redis", user: "u".repeat(32) }), true).fields.user).toBeUndefined();
  });

  // 8 characters minimum, blank and whitespace-only refused, and NO composition
  // rules — Trove enforces none.
  it.each([["a"], ["short"], ["1234567"]])("refuses the %s-length password", (p) => {
    expect(validateDatabaseCreate(form({ password: p }), true).fields.password).toBe(
      "Password must be at least 8 characters",
    );
  });
  it("reports a whitespace-only password as required, not as too short", () => {
    expect(validateDatabaseCreate(form({ password: "   " }), true).fields.password).toBe(
      "Password is required",
    );
  });
  it.each([["12345678"], ["correct horse battery"], ["        x"]])("accepts %s", (p) => {
    expect(validateDatabaseCreate(form({ password: p }), true).fields.password).toBeUndefined();
  });

  // Trove's own pattern, quoted from its 400: `^[%]?[\w(-).]*[%]?$`.
  it.each([["not a host!!"], ["my-host"], ["10.0.0.5/24"], ["a b"]])("refuses host %s", (h) => {
    expect(validateDatabaseCreate(form({ host: h }), true).fields.host).toBe(
      "Host can use only letters, digits, and _ . ( ), with an optional leading or trailing %",
    );
  });
  // Python's `\w` is Unicode-aware, so Trove accepts these — the client must too.
  it.each([["%"], ["10.0.0.5"], ["app_host"], ["хост"], ["10.0.%"]])("accepts host %s", (h) => {
    expect(validateDatabaseCreate(form({ host: h }), true).fields.host).toBeUndefined();
  });

  // No identifier rule: `vt-db;drop` is accepted by client AND Trove, and the
  // schema really is created. A MySQL-identifier rule here would be stricter
  // than the backend. Emptiness and the engine's length limit are the only
  // schema rules.
  it("does NOT invent a schema-name rule the backend does not have", () => {
    const r = validateDatabaseCreate(form({ schema: "vt-db;drop" }), true);
    expect(r.fields.schema).toBeUndefined();
    expect(r.count).toBe(0);
  });

  it.each([
    ["MariaDB", 64],
    ["MySQL", 64],
    ["PostgreSQL", 63],
  ])("%s: refuses a schema name over %i characters and accepts one at the limit", (datastore, max) => {
    const host = datastore === "PostgreSQL" ? "" : "%";
    expect(validateDatabaseCreate(form({ datastore, host, schema: "s".repeat(max) }), true).fields.schema).toBeUndefined();
    expect(validateDatabaseCreate(form({ datastore, host, schema: "s".repeat(max + 1) }), true).fields.schema).toBe(
      `Database must be ${max} characters or fewer`,
    );
  });

  it("does NOT require host for PostgreSQL — Trove rejects one", () => {
    const r = validateDatabaseCreate(form({ datastore: "PostgreSQL", host: "" }), true);
    expect(r.fields.host).toBeUndefined();
    expect(r.count).toBe(0);
  });
});

describe("allowed source ranges", () => {
  it("names the offending value verbatim", () => {
    const r = validateDatabaseCreate(form({ cidrs: ["10.20.0.0/24", "nope"] }), true);
    expect(r.sections.network).toContain("“nope” is not a valid CIDR");
  });
  it("rejects out-of-range octets that Trove's own pattern would accept", () => {
    expect(isValidCidr("999.999.999.999/8", "4")).toBe(false);
    expect(isValidCidr("10.20.0.0/33", "4")).toBe(false);
    expect(isValidCidr("10.20.0.0/24", "4")).toBe(true);
  });
});

describe("availability zone is required — there is no scheduler-choice option", () => {
  it("reports a missing AZ", () => {
    expect(validateDatabaseCreate(form({ az: "" }), true).fields.az).toBe(
      "Select an availability zone",
    );
  });
});

describe("hostApplies", () => {
  it("is false only for PostgreSQL", () => {
    expect(hostApplies("PostgreSQL")).toBe(false);
    expect(hostApplies("MariaDB")).toBe(true);
    expect(hostApplies("MySQL")).toBe(true);
  });
});

describe("restore constraint", () => {
  it("adds nothing for a restorable backup whose volume holds it", () => {
    expect(validateDatabaseCreate(form(), true, { block: null, minVolumeGb: 2 }).count).toBe(0);
  });

  it("refuses submit with the block as the engine section's lead message, ahead of the name error", () => {
    const result = validateDatabaseCreate(form({ name: "" }), true, {
      block: "This backup no longer exists",
      minVolumeGb: 1,
    });
    expect(result.sections.engine?.[0]).toBe("This backup no longer exists");
    expect(result.sections.engine).toContain("Name is required");
    expect(result.count).toBe(2);
  });

  it("raises the volume floor to the backup's size", () => {
    const result = validateDatabaseCreate(form({ volume: "1" }), true, { block: null, minVolumeGb: 2 });
    expect(result.fields.volume).toBe("Volume size must be between 2 and 100");
    expect(validateDatabaseCreate(form({ volume: "2" }), true, { block: null, minVolumeGb: 2 }).count).toBe(0);
  });

  it("keeps a floor of 1 for a plain create", () => {
    expect(validateDatabaseCreate(form({ volume: "0" }), true).fields.volume).toBe("Volume size must be between 1 and 100");
  });
});

describe("the volume ceiling", () => {
  it("is the shared Trove limit: the maximum passes and one more is refused", () => {
    expect(validateDatabaseCreate(form({ volume: String(TROVE_MAX_VOLUME_GB) }), true).fields.volume).toBeUndefined();
    expect(validateDatabaseCreate(form({ volume: String(TROVE_MAX_VOLUME_GB + 1) }), true).fields.volume).toBe(
      `Volume size must be between 1 and ${TROVE_MAX_VOLUME_GB}`,
    );
  });
});

describe("name limit hints — what the guest agent enforces after the API accepts", () => {
  it.each([["MySQL"], ["MariaDB"], ["mysql"]])("%s: 64-character schema, 16-character user", (ds) => {
    expect(schemaNameHint(ds)).toBe("64 characters or fewer.");
    expect(userNameHint(ds)).toBe("16 characters or fewer.");
  });
  it("PostgreSQL: 63-character schema and user name", () => {
    expect(schemaNameHint("PostgreSQL")).toBe("63 characters or fewer.");
    expect(userNameHint("PostgreSQL")).toBe("63 characters or fewer.");
  });
  it("another datastore: the 32-character user name cap", () => {
    expect(userNameHint("Redis")).toBe("32 characters or fewer.");
  });
});
