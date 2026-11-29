import { describe, expect, jest, test } from "@jest/globals";
import {
  canonicalizeType,
  INTERNAL_MIGRATION_TABLES,
  normalizeExpression,
  normalizeExpressionForComparison,
  normalizeLiveSqlSchemas,
  normalizeMongoIntrospection,
  normalizeSchemaFile,
} from "../src/services/schemaSnapshotNormalizer";
import {
  extractViewBody,
  extractViewMetadata,
  introspectLiveCanonicalAST,
} from "../src/services/liveSchemaIntrospector";
import * as connectorRegistry from "../src/services/connectorRegistry";
import * as mongoModule from "../src/connectors/mongo";
import { DBType } from "../src/types";
import type { SchemaFile } from "../src/services/projectStore";

describe("schemaSnapshotNormalizer", () => {
  test("canonicalizes PostgreSQL and MySQL type aliases", () => {
    expect(canonicalizeType("int4", "postgresql")).toBe("integer");
    expect(canonicalizeType("INT8", "postgresql")).toBe("bigint");
    expect(canonicalizeType("bool", "postgresql")).toBe("boolean");
    expect(canonicalizeType("timestamptz", "postgresql")).toBe("timestamp with time zone");
    expect(canonicalizeType("character varying(120)", "postgresql")).toBe("varchar(120)");

    expect(canonicalizeType("int(11)", "mysql")).toBe("int");
    expect(canonicalizeType("bigint(20) unsigned", "mysql")).toBe("bigint unsigned");
    expect(canonicalizeType("tinyint(4)", "mariadb")).toBe("tinyint");
  });

  test("normalizes whitespace while preserving identifier quoting in expressions", () => {
    expect(normalizeExpression('  ( "age"  >  0 )  ')).toBe('("age" > 0)');
    expect(normalizeExpression("`status` IN ('active',  'pending')")).toBe(
      "`status` IN ('active', 'pending')",
    );
    expect(normalizeExpression('SELECT  "select"  FROM  "t"')).toBe('SELECT "select" FROM "t"');
    expect(normalizeExpression("   ")).toBeNull();
    expect(normalizeExpression(null)).toBeNull();
  });

  test("preserves PostgreSQL dollar-quoted strings and avoids false matches inside identifiers", () => {
    expect(normalizeExpression("SELECT  $$A  B$$")).toBe("SELECT $$A  B$$");
    expect(normalizeExpression("SELECT  $tag$hello   world$tag$")).toBe(
      "SELECT $tag$hello   world$tag$",
    );
    expect(normalizeExpression("SELECT  $é$alice  bob$é$")).toBe("SELECT $é$alice  bob$é$");
    expect(normalizeExpression("SELECT  foo$tag$  +  1")).toBe("SELECT foo$tag$ + 1");
    expect(normalizeExpression("SELECT  foo$$a  b$$")).toBe("SELECT foo$$a b$$");
    expect(normalizeExpression("SELECT  $1  +  $2")).toBe("SELECT $1 + $2");
  });

  test("computes dialect-aware comparison form without mutating quoted SQL", () => {
    expect(normalizeExpressionForComparison('("age" > 0)', "postgresql")).toBe("(age > 0)");
    expect(normalizeExpressionForComparison('SELECT "select" FROM "t"', "postgresql")).toBe(
      'SELECT "select" FROM t',
    );
    expect(normalizeExpressionForComparison('("Age" > 0)', "postgresql")).toBe('("Age" > 0)');
    expect(normalizeExpressionForComparison("`status` IN ('active', 'pending')", "mysql")).toBe(
      "status IN ('active', 'pending')",
    );
    expect(normalizeExpressionForComparison('"status" = 1', "mysql")).toBe('"status" = 1');
  });

  test("excludes all internal migration tables and sorts deterministically", () => {
    const schemaFile: SchemaFile = {
      version: 2,
      projectId: "proj-1",
      databaseId: "db-1",
      dialect: "postgresql",
      cachedAt: "2026-01-01T00:00:00Z",
      relwaveVersion: "1.3.5",
      schemaHash: "abc",
      schemas: [
        {
          name: "z_schema",
          tables: [],
          enums: [],
          views: [],
        },
        {
          name: "public",
          tables: [
            ...Array.from(INTERNAL_MIGRATION_TABLES).map((name) => ({
              name,
              type: "BASE TABLE",
              columns: [],
              indexes: [],
              foreignKeys: [],
              checks: [],
            })),
            {
              name: "users",
              type: "BASE TABLE",
              columns: [
                {
                  name: "email",
                  type: "character varying(255)",
                  nullable: false,
                  isPrimaryKey: false,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: true,
                  isSerial: false,
                  ordinalPosition: 2,
                },
                {
                  name: "id",
                  type: "int4",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: true,
                  ordinalPosition: 1,
                },
              ],
              indexes: [
                { name: "idx_z", columns: ["email"], unique: true },
                { name: "idx_a", columns: ["id"], unique: true },
              ],
              foreignKeys: [],
              checks: [],
            },
            {
              name: "accounts",
              type: "BASE TABLE",
              columns: [],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
          enums: [
            { name: "role_enum", values: ["admin", "user"] },
            { name: "alert_enum", values: ["low", "high"] },
          ],
          views: [
            { name: "v_users", definition: 'SELECT  "id"  FROM  "users"' },
            { name: "v_accounts", definition: "SELECT 1" },
          ],
        },
      ],
    };

    const ast = normalizeSchemaFile(schemaFile);
    expect(ast.dialect).toBe("postgresql");
    expect(ast.schemas.map((s) => s.name)).toEqual(["public", "z_schema"]);

    const pub = ast.schemas[0];
    expect(pub.tables.map((t) => t.name)).toEqual(["accounts", "users"]);
    expect(pub.enums.map((e) => e.name)).toEqual(["alert_enum", "role_enum"]);
    expect(pub.views.map((v) => v.name)).toEqual(["v_accounts", "v_users"]);
    expect(pub.views[1].definition).toBe('SELECT "id" FROM "users"');

    const users = pub.tables[1];
    expect(users.columns.map((c) => c.name)).toEqual(["email", "id"]);
    expect(users.columns[0].type).toBe("varchar(255)");
    expect(users.columns[1].type).toBe("integer");
    expect(users.indexes.map((i) => i.name)).toEqual(["idx_a", "idx_z"]);
  });

  test("normalizes live SQL introspection with flat index/FK rows", () => {
    const live = {
      schemas: [
        {
          name: "public",
          tables: [
            {
              name: "orders",
              type: "BASE TABLE",
              columns: [
                {
                  name: "id",
                  type: "int8",
                  nullable: false,
                  isPrimaryKey: true,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: true,
                  ordinalPosition: 1,
                },
                {
                  name: "user_id",
                  type: "int8",
                  nullable: false,
                  isPrimaryKey: false,
                  isForeignKey: true,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 2,
                },
              ],
              indexes: [
                {
                  table_name: "orders",
                  index_name: "idx_orders_composite",
                  column_name: "id",
                  is_unique: false,
                  is_primary: false,
                  index_type: "BTREE",
                  ordinal_position: 2,
                },
                {
                  table_name: "orders",
                  index_name: "idx_orders_composite",
                  column_name: "user_id",
                  is_unique: false,
                  is_primary: false,
                  index_type: "BTREE",
                  ordinal_position: 1,
                },
              ],
              foreignKeys: [
                {
                  constraint_name: "fk_orders_user",
                  source_schema: "public",
                  source_table: "orders",
                  source_column: "user_id",
                  target_schema: "public",
                  target_table: "users",
                  target_column: "id",
                  update_rule: "no action",
                  delete_rule: "cascade",
                  ordinal_position: 1,
                },
              ],
              checkConstraints: [
                {
                  constraint_name: "chk_positive",
                  definition: '( "id" > 0 )',
                },
              ],
            },
            {
              name: "_relwave_migrations",
              type: "BASE TABLE",
              columns: [],
              indexes: [],
              foreignKeys: [],
              checkConstraints: [],
            },
          ],
          enumTypes: [{ enum_name: "status", enum_value: "open" }],
        },
      ],
    };

    const ast = normalizeLiveSqlSchemas(live, "postgres");
    expect(ast.dialect).toBe("postgresql");
    const orders = ast.schemas[0].tables[0];
    expect(ast.schemas[0].tables).toHaveLength(1);
    expect(orders.indexes[0].columns).toEqual(["user_id", "id"]);
    expect(orders.foreignKeys[0]).toEqual({
      name: "fk_orders_user",
      columns: ["user_id"],
      referencedSchema: "public",
      referencedTable: "users",
      referencedColumns: ["id"],
      onDelete: "CASCADE",
      onUpdate: "NO ACTION",
    });
    expect(orders.checks[0]).toEqual({
      name: "chk_positive",
      expression: '("id" > 0)',
    });
    expect(ast.schemas[0].enums[0]).toEqual({
      name: "status",
      values: ["open"],
    });
  });

  test("normalizes MongoDB introspection and filters system/internal collections", () => {
    const ast = normalizeMongoIntrospection([
      {
        name: "users",
        type: "collection",
        indexes: [
          { name: "email_1", key: { email: 1 }, unique: true },
          { name: "_id_", key: { _id: 1 }, unique: false },
        ],
        validator: { $jsonSchema: { bsonType: "object" } },
      },
      { name: "system.views", type: "view" },
      { name: "_relwave_migrations", type: "collection" },
    ]);

    expect(ast.dialect).toBe("mongodb");
    expect(ast.collections).toHaveLength(1);
    expect(ast.collections![0].indexes.map((i) => i.name)).toEqual(["_id_", "email_1"]);
  });

  test("preserves quoted values in SQL types and skips prototype keys", () => {
    expect(canonicalizeType("ENUM('Open','Closed')", "mysql")).toBe("enum('Open', 'Closed')");
    expect(canonicalizeType("enum( 'Active' , 'In  Progress' )", "mysql")).toBe(
      "enum('Active', 'In  Progress')",
    );
    expect(canonicalizeType("constructor", "postgresql")).toBe("constructor");
    expect(canonicalizeType("toString", "postgresql")).toBe("tostring");
  });

  test("preserves SQL string literal contents and significant identifier quotes in expressions", () => {
    expect(normalizeExpression("'A  B'")).toBe("'A  B'");
    expect(normalizeExpression(`"Status" = 'Active  User'`)).toBe(`"Status" = 'Active  User'`);
    expect(normalizeExpression(`'hello "age"  world'`)).toBe(`'hello "age"  world'`);
  });

  test("respects dialect override and engine metadata for saved DuckDB snapshots labeled sqlite", () => {
    const saved = {
      version: 2,
      projectId: "proj-1",
      databaseId: "db-1",
      dialect: "sqlite",
      cachedAt: "2026-01-01T00:00:00Z",
      relwaveVersion: "1.3.5",
      schemaHash: "abc",
      schemas: [
        {
          name: "main",
          tables: [
            {
              name: "metrics",
              type: "BASE TABLE",
              columns: [
                {
                  name: "amount",
                  type: "DECIMAL(10,2)",
                  nullable: false,
                  isPrimaryKey: false,
                  isForeignKey: false,
                  defaultValue: null,
                  isUnique: false,
                  isSerial: false,
                  ordinalPosition: 1,
                },
              ],
              indexes: [],
              foreignKeys: [],
              checks: [],
            },
          ],
          enums: [],
          views: [],
        },
      ],
    } as SchemaFile;

    const overridden = normalizeSchemaFile(saved, "duckdb");
    expect(overridden.dialect).toBe("duckdb");
    expect(overridden.schemas[0].tables[0].columns[0].type).toBe("numeric(10, 2)");

    const withEngine = normalizeSchemaFile({ ...saved, engine: "duckdb" });
    expect(withEngine.dialect).toBe("duckdb");
    expect(withEngine.schemas[0].tables[0].columns[0].type).toBe("numeric(10, 2)");
  });

  test("preserves explicit composite primary key order and leaves column-flag-only PK order undefined", () => {
    const live = {
      schemas: [
        {
          name: "public",
          tables: [
            {
              name: "memberships",
              type: "BASE TABLE",
              columns: [
                {
                  name: "tenant_id",
                  type: "int4",
                  not_nullable: true,
                  is_primary_key: true,
                  ordinalPosition: 2,
                },
                {
                  name: "user_id",
                  type: "int4",
                  not_nullable: true,
                  is_primary_key: true,
                  ordinalPosition: 1,
                },
              ],
              primaryKeys: [{ column_name: "user_id" }, { column_name: "tenant_id" }],
            },
            {
              name: "audit_keys",
              type: "BASE TABLE",
              columns: [
                {
                  name: "z_col",
                  type: "text",
                  not_nullable: true,
                  isPrimaryKey: true,
                  ordinalPosition: 1,
                },
                {
                  name: "a_col",
                  type: "text",
                  not_nullable: true,
                  isPrimaryKey: true,
                  ordinalPosition: 2,
                },
              ],
            },
          ],
        },
      ],
    };

    const ast = normalizeLiveSqlSchemas(live, "postgresql");
    const audit = ast.schemas[0].tables.find((t) => t.name === "audit_keys")!;
    const memberships = ast.schemas[0].tables.find((t) => t.name === "memberships")!;

    expect(memberships.columns.map((c) => c.name)).toEqual(["tenant_id", "user_id"]);
    expect(memberships.primaryKeyColumns).toEqual(["user_id", "tenant_id"]);
    expect(audit.columns.map((c) => c.name)).toEqual(["a_col", "z_col"]);
    expect(audit.columns.filter((c) => c.isPrimaryKey).map((c) => c.name)).toEqual([
      "a_col",
      "z_col",
    ]);
    expect(audit.primaryKeyColumns).toBeUndefined();
  });

  test("extractViewBody normalizes SQLite and DuckDB DDL while preserving PostgreSQL/MySQL bodies", () => {
    expect(extractViewBody('CREATE VIEW "v_as" ("as_col") AS SELECT 1 AS x', DBType.SQLITE)).toBe(
      "SELECT 1 AS x",
    );
    expect(
      extractViewBody(
        "CREATE OR REPLACE VIEW main.v_cte AS WITH cte AS (SELECT 1) SELECT * FROM cte;",
        DBType.DUCKDB,
      ),
    ).toBe("WITH cte AS (SELECT 1) SELECT * FROM cte");
    expect(extractViewBody(" SELECT users.id FROM users;", DBType.POSTGRES)).toBe(
      " SELECT users.id FROM users;",
    );
    expect(extractViewBody("select `id` from `users`", DBType.MYSQL)).toBe(
      "select `id` from `users`",
    );
  });

  test("attaches original driver error as cause when MongoDB index introspection fails", async () => {
    const driverErr = Object.assign(new Error("topology closed"), {
      name: "MongoTopologyClosedError",
    });
    const selectDbSpy = jest.spyOn(mongoModule, "selectDb").mockReturnValue({
      listCollections: () => ({
        toArray: async () => [{ name: "users", type: "collection", options: {} }],
      }),
    } as any);
    const listIndexesSpy = jest
      .spyOn(mongoModule.mongoConnector, "listIndexes")
      .mockRejectedValue(driverErr);

    const mockDbService = {
      withConnection: async (
        _id: string,
        fn: (conn: any, db: any, dbType: DBType) => Promise<any>,
      ) => fn({}, {}, DBType.MONGODB),
    } as any;

    try {
      let caught: any;
      try {
        await introspectLiveCanonicalAST(mockDbService, {} as any, "db-mongo");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught.message).toContain(
        "Failed to introspect indexes for MongoDB collection 'users'",
      );
      expect(caught.cause).toBe(driverErr);
    } finally {
      selectDbSpy.mockRestore();
      listIndexesSpy.mockRestore();
    }
  });

  test("waits for all schema reads to settle before rejecting inside withConnection", async () => {
    let secondFinished = false;
    let leaseReleased = false;
    let secondSettledBeforeLeaseReleased = false;

    const fakeConnector = {
      listSchemas: async () => [{ name: "s_fail" }, { name: "s_slow" }],
      listTables: async (_conn: unknown, schema: string) => {
        if (schema === "s_fail") {
          throw new Error("boom in s_fail");
        }
        return [];
      },
      getSchemaMetadataBatch: async (_conn: unknown, schema: string) => {
        if (schema === "s_slow") {
          await new Promise((resolve) => setTimeout(resolve, 25));
          secondFinished = true;
        }
        return { tables: new Map() };
      },
    };

    const getConnSpy = jest
      .spyOn(connectorRegistry, "getConnector")
      .mockReturnValue(fakeConnector as any);

    const mockDbService = {
      withConnection: async (
        _id: string,
        fn: (conn: any, db: any, dbType: DBType) => Promise<any>,
      ) => {
        try {
          return await fn({}, {}, DBType.POSTGRES);
        } finally {
          secondSettledBeforeLeaseReleased = secondFinished;
          leaseReleased = true;
        }
      },
    } as any;

    try {
      await expect(introspectLiveCanonicalAST(mockDbService, {} as any, "db-pg")).rejects.toThrow(
        "boom in s_fail",
      );
      expect(leaseReleased).toBe(true);
      expect(secondSettledBeforeLeaseReleased).toBe(true);
    } finally {
      getConnSpy.mockRestore();
    }
  });

  test("rejects ClickHouse live batch when listed base table has empty columns", async () => {
    const fakeConnector = {
      listSchemas: async () => [{ name: "analytics" }],
      listTables: async () => [{ name: "events", type: "BASE TABLE" }],
      getSchemaMetadataBatch: async () => ({
        tables: new Map([
          [
            "events",
            {
              columns: [],
              primaryKeys: [],
              foreignKeys: [],
              indexes: [],
              uniqueConstraints: [],
              checkConstraints: [],
            },
          ],
        ]),
      }),
    };

    const getConnSpy = jest
      .spyOn(connectorRegistry, "getConnector")
      .mockReturnValue(fakeConnector as any);

    const mockDbService = {
      withConnection: async (
        _id: string,
        fn: (conn: any, db: any, dbType: DBType) => Promise<any>,
      ) => fn({}, {}, DBType.CLICKHOUSE),
    } as any;

    try {
      await expect(introspectLiveCanonicalAST(mockDbService, {} as any, "db-ch")).rejects.toThrow(
        /Incomplete ClickHouse metadata/,
      );
    } finally {
      getConnSpy.mockRestore();
    }
  });

  test("preserves newline terminators after SQL line comments in normalizeExpression", () => {
    expect(normalizeExpression("SELECT  1  -- note\n  UNION ALL  SELECT  2")).toBe(
      "SELECT 1 -- note\nUNION ALL SELECT 2",
    );
    expect(normalizeExpression("SELECT 1 -- note\r\n  UNION ALL SELECT 2")).toBe(
      "SELECT 1 -- note\nUNION ALL SELECT 2",
    );
    expect(normalizeExpression("( SELECT 1 -- note\n  )")).toBe("(SELECT 1 -- note\n)");
    expect(normalizeExpression('SELECT 1 -- "age"\nUNION ALL SELECT "age" FROM t')).toBe(
      'SELECT 1 -- "age"\nUNION ALL SELECT "age" FROM t',
    );
    expect(
      normalizeExpressionForComparison(
        'SELECT 1 -- "age"\nUNION ALL SELECT "age" FROM t',
        "postgresql",
      ),
    ).toBe('SELECT 1 -- "age"\nUNION ALL SELECT age FROM t');
  });

  test("keeps quoted non-unquotable dialect keywords distinct while equating ordinary identifiers", () => {
    for (const kw of [
      "localtimestamp",
      "localtime",
      "current_timestamp",
      "current_date",
      "current_time",
      "current_user",
      "session_user",
      "user",
      "current_catalog",
      "current_role",
      "current_schema",
      "system_user",
    ]) {
      expect(normalizeExpressionForComparison(`SELECT "${kw}" FROM t`, "postgresql")).toBe(
        `SELECT "${kw}" FROM t`,
      );
      expect(normalizeExpressionForComparison(`SELECT ${kw} FROM t`, "postgresql")).toBe(
        `SELECT ${kw} FROM t`,
      );
    }
    expect(normalizeExpressionForComparison('SELECT "age" FROM t', "postgresql")).toBe(
      "SELECT age FROM t",
    );
    expect(normalizeExpressionForComparison('SELECT "pragma" FROM t', "sqlite")).toBe(
      'SELECT "pragma" FROM t',
    );
    expect(normalizeExpressionForComparison("SELECT `utc_timestamp` FROM t", "mysql")).toBe(
      "SELECT `utc_timestamp` FROM t",
    );
  });

  test("extractViewMetadata captures explicit view columns and handles SQLite backslash view names", () => {
    expect(extractViewMetadata('CREATE VIEW "v\\"' + " AS SELECT 1", DBType.SQLITE)).toEqual({
      body: "SELECT 1",
    });
    expect(extractViewBody('CREATE VIEW "v\\"' + " AS SELECT 1", DBType.SQLITE)).toBe("SELECT 1");
    expect(
      extractViewMetadata('CREATE VIEW "v""q" ("x", "y""z") AS SELECT 1, 2;', DBType.SQLITE),
    ).toEqual({
      body: "SELECT 1, 2",
      columns: ["x", 'y"z'],
    });
    expect(extractViewMetadata("CREATE VIEW v(x) AS SELECT 1", DBType.SQLITE)).toEqual({
      body: "SELECT 1",
      columns: ["x"],
    });
    expect(extractViewMetadata("CREATE VIEW v AS SELECT 1", DBType.DUCKDB)).toEqual({
      body: "SELECT 1",
    });

    const ast = normalizeLiveSqlSchemas(
      {
        schemas: [
          {
            name: "main",
            tables: [],
            views: [
              { name: "v_cols", definition: "SELECT 1, 2", columns: ["a", "b"] },
              { name: "v_plain", definition: "SELECT 1" },
            ],
          },
        ],
      },
      "sqlite",
    );
    expect(ast.schemas[0].views).toEqual([
      { name: "v_cols", definition: "SELECT 1, 2", columns: ["a", "b"] },
      { name: "v_plain", definition: "SELECT 1" },
    ]);
  });

  test("ClickHouse uses reportedPrimaryKeys instead of fallback and rejects batch metadata errors", async () => {
    const fakeConnector = {
      listSchemas: async () => [{ name: "analytics" }],
      listTables: async () => [{ name: "events", type: "BASE TABLE" }],
      getSchemaMetadataBatch: async () => ({
        tables: new Map([
          [
            "events",
            {
              columns: [{ name: "id", type: "UInt64", not_nullable: true, is_primary_key: false }],
              primaryKeys: [{ column_name: "id" }],
              reportedPrimaryKeys: [],
              foreignKeys: [],
              indexes: [],
              uniqueConstraints: [],
              checkConstraints: [],
            },
          ],
        ]),
      }),
    };

    const getConnSpy = jest
      .spyOn(connectorRegistry, "getConnector")
      .mockReturnValue(fakeConnector as any);

    const mockDbService = {
      withConnection: async (
        _id: string,
        fn: (conn: any, db: any, dbType: DBType) => Promise<any>,
      ) => fn({}, {}, DBType.CLICKHOUSE),
    } as any;

    try {
      const ast = await introspectLiveCanonicalAST(mockDbService, {} as any, "db-ch");
      expect(ast.schemas[0].tables[0].primaryKeyColumns).toBeUndefined();

      fakeConnector.getSchemaMetadataBatch = async () =>
        ({
          tables: new Map(),
          indexMetadataError: new Error("system.data_skipping_indices failed"),
        }) as any;
      await expect(introspectLiveCanonicalAST(mockDbService, {} as any, "db-ch")).rejects.toThrow(
        /Incomplete ClickHouse index metadata/,
      );

      fakeConnector.getSchemaMetadataBatch = async () =>
        ({
          tables: new Map(),
          columnMetadataErrors: new Map([["events", new Error("DESCRIBE failed")]]),
        }) as any;
      await expect(introspectLiveCanonicalAST(mockDbService, {} as any, "db-ch")).rejects.toThrow(
        /Incomplete ClickHouse column metadata/,
      );
    } finally {
      getConnSpy.mockRestore();
    }
  });

  test("prefers throwing fatal connection rejection over earlier non-fatal schema rejection", async () => {
    const nonFatal = new Error("permission denied on schema s1");
    const fatal = new Error("ECONNRESET");

    const fakeConnector = {
      listSchemas: async () => [{ name: "s1" }, { name: "s2" }],
      listTables: async (_conn: unknown, schema: string) => {
        if (schema === "s1") throw nonFatal;
        throw fatal;
      },
      getSchemaMetadataBatch: async () => ({ tables: new Map() }),
    };

    const getConnSpy = jest
      .spyOn(connectorRegistry, "getConnector")
      .mockReturnValue(fakeConnector as any);

    const mockDbService = {
      isFatalConnectionError: (err: unknown) => err === fatal,
      withConnection: async (
        _id: string,
        fn: (conn: any, db: any, dbType: DBType) => Promise<any>,
      ) => fn({}, {}, DBType.POSTGRES),
    } as any;

    try {
      await expect(introspectLiveCanonicalAST(mockDbService, {} as any, "db-pg")).rejects.toBe(
        fatal,
      );
    } finally {
      getConnSpy.mockRestore();
    }
  });

  test("applies MySQL/MariaDB whitespace rule for -- comments while keeping -- comments in other dialects", () => {
    const arithWithCrlf = "SELECT 1--LENGTH('a\r\n  b')";
    expect(normalizeExpression(arithWithCrlf, "mysql")).toBe("SELECT 1--LENGTH('a\r\n  b')");
    expect(normalizeExpression(arithWithCrlf, "mariadb")).toBe("SELECT 1--LENGTH('a\r\n  b')");
    expect(normalizeExpression("SELECT  1--LENGTH(x)", "mysql")).toBe("SELECT 1--LENGTH(x)");
    expect(normalizeExpression("SELECT  1--LENGTH(x)", "mariadb")).toBe("SELECT 1--LENGTH(x)");

    // Actual MySQL/MariaDB line comments (space, tab, newline, control char, EOF)
    expect(normalizeExpression("SELECT 1 -- comment\r\n  FROM t", "mysql")).toBe(
      "SELECT 1 -- comment\nFROM t",
    );
    expect(normalizeExpression("SELECT 1 --\tcomment\r\n  FROM t", "mariadb")).toBe(
      "SELECT 1 --\tcomment\nFROM t",
    );
    expect(normalizeExpression("SELECT 1 --\n  FROM t", "mysql")).toBe("SELECT 1 --\nFROM t");
    expect(normalizeExpression("SELECT 1 --\x01ctrl\r\n  FROM t", "mysql")).toBe(
      "SELECT 1 --\x01ctrl\nFROM t",
    );
    expect(normalizeExpression("SELECT 1 --", "mysql")).toBe("SELECT 1 --");

    // Non-MySQL dialects still treat -- without space as a line comment
    for (const d of ["postgresql", "sqlite", "duckdb", "clickhouse"] as const) {
      expect(normalizeExpression("SELECT 1--note\r\n  FROM t", d)).toBe("SELECT 1--note\nFROM t");
    }

    // Full view/check/default normalization via normalizeSchemaFile passes dialect
    const mysqlAst = normalizeSchemaFile({
      dialect: "mysql",
      schemas: [
        {
          name: "app",
          tables: [],
          enums: [],
          views: [{ name: "v_arith", definition: arithWithCrlf }],
        },
      ],
    });
    expect(mysqlAst.schemas[0].views[0].definition).toBe("SELECT 1--LENGTH('a\r\n  b')");
  });

  test("extractViewMetadata handles non-ASCII unicode identifier prefix followed by 'as'", () => {
    const result = extractViewMetadata("CREATE VIEW 🚀as(x) AS SELECT 1", DBType.SQLITE);
    expect(result).toEqual({
      body: "SELECT 1",
      columns: ["x"],
    });

    const result2 = extractViewMetadata("CREATE VIEW aſ(x) AS SELECT 1", DBType.SQLITE);
    expect(result2).toEqual({
      body: "SELECT 1",
      columns: ["x"],
    });
  });

  test("normalizeExpression preserves trailing newline for MySQL '#' comment and adjacent PG strings", () => {
    expect(normalizeExpression("SELECT 1 # comment\n+ 2", "mysql")).toBe("SELECT 1 # comment\n+ 2");
    expect(normalizeExpression("SELECT 'hello'\n'world'", "postgresql")).toBe(
      "SELECT 'hello'\n'world'",
    );
  });
});
