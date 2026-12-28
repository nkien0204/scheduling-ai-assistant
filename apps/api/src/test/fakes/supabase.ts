// In-memory stand-in for the Supabase service client, covering only the
// chainable surface the routes actually use (from/select/insert/update/delete/
// eq/in/gte/order/limit/single/maybeSingle, thenable). Lets route tests catch a missing
// user_id filter (CLAUDE.md architecture rule 2) without a real Postgres
// instance.
//
// Simplification: unlike real Postgrest, insert/update here always return the
// affected row(s) even without an explicit .select(). No current route reads
// that return value without already chaining .select(), so it hasn't mattered
// — but don't rely on it if that changes.
import { randomUUID } from "node:crypto";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
type Filter = { col: string; op: "eq" | "in" | "gte"; value: unknown };
type QueryResult = { data: unknown; error: { message: string; code?: string } | null };

// Real Postgres returns null (not undefined) for any nullable column an insert
// didn't set. This fake has no table schema to derive that from generically,
// so these two tables' known nullable columns are listed by hand.
const NULLABLE_COLUMN_DEFAULTS: Record<string, Row> = {
  connections: {
    error_reason: null,
    linked_chat_id: null,
    private_link_code_hash: null,
    private_link_code_expires_at: null,
    group_link_code_hash: null,
    group_link_code_expires_at: null,
  },
  connection_groups: {
    name: null,
  },
  chat_messages: {
    proposal: null,
    proposal_status: null,
  },
};

// Unique constraints from supabase/migrations that routes rely on (the
// webhook dedup depends on raw_messages' key). An insert that breaks one fails
// with Postgres' unique_violation code, like the real database.
const UNIQUE_KEYS: Record<string, string[][]> = {
  raw_messages: [["connection_id", "zalo_message_id"]],
  connection_groups: [["connection_id", "chat_id"]],
};

function matches(row: Row, filters: Filter[]): boolean {
  return filters.every((f) => {
    if (f.op === "eq") return row[f.col] === f.value;
    // Timestamps only: both sides are UTC ISO strings, which sort as text.
    if (f.op === "gte") return String(row[f.col]) >= String(f.value);
    return Array.isArray(f.value) && (f.value as unknown[]).includes(row[f.col]);
  });
}

class FakeQueryBuilder implements PromiseLike<QueryResult> {
  private filters: Filter[] = [];
  private op: "select" | "insert" | "update" | "delete" = "select";
  private payload: Row | undefined;
  private sort: { col: string; ascending: boolean } | undefined;
  private maxRows: number | undefined;
  private wantsSingle = false;
  private wantsMaybeSingle = false;

  constructor(
    private readonly tables: Tables,
    private readonly table: string,
  ) {}

  select(_columns = "*"): this {
    return this;
  }
  insert(payload: Row): this {
    this.op = "insert";
    this.payload = payload;
    return this;
  }
  update(payload: Row): this {
    this.op = "update";
    this.payload = payload;
    return this;
  }
  delete(): this {
    this.op = "delete";
    return this;
  }
  eq(col: string, value: unknown): this {
    this.filters.push({ col, op: "eq", value });
    return this;
  }
  // Real Postgrest reserves .is() for IS NULL/IS TRUE/IS FALSE (not usable with
  // =), but as a plain equality check against an in-memory row it's the same.
  is(col: string, value: unknown): this {
    this.filters.push({ col, op: "eq", value });
    return this;
  }
  in(col: string, value: unknown[]): this {
    this.filters.push({ col, op: "in", value });
    return this;
  }
  gte(col: string, value: unknown): this {
    this.filters.push({ col, op: "gte", value });
    return this;
  }
  order(col: string, { ascending = true }: { ascending?: boolean } = {}): this {
    this.sort = { col, ascending };
    return this;
  }
  limit(count: number): this {
    this.maxRows = count;
    return this;
  }
  single(): this {
    this.wantsSingle = true;
    return this;
  }
  maybeSingle(): this {
    this.wantsMaybeSingle = true;
    return this;
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }

  private execute(): QueryResult {
    const rows = this.tables[this.table] ?? (this.tables[this.table] = []);
    const now = new Date().toISOString();

    if (this.op === "insert") {
      const duplicate = (UNIQUE_KEYS[this.table] ?? []).some((cols) =>
        rows.some((r) => cols.every((col) => r[col] === this.payload?.[col])),
      );
      if (duplicate) {
        return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
      }
      const row: Row = {
        id: randomUUID(),
        created_at: now,
        updated_at: now,
        linked_at: now,
        ...NULLABLE_COLUMN_DEFAULTS[this.table],
        ...(this.table === "chat_messages" ? { seq: rows.length + 1 } : {}),
        ...this.payload,
      };
      rows.push(row);
      return this.wantsSingle ? { data: row, error: null } : { data: [row], error: null };
    }

    if (this.op === "delete") {
      this.tables[this.table] = rows.filter((r) => !matches(r, this.filters));
      return { data: null, error: null };
    }

    let matched =
      this.op === "update"
        ? (() => {
            const found = rows.filter((r) => matches(r, this.filters));
            for (const row of found) Object.assign(row, this.payload, { updated_at: now });
            return found;
          })()
        : rows.filter((r) => matches(r, this.filters));

    const sort = this.sort;
    if (sort) {
      const direction = sort.ascending ? 1 : -1;
      matched = [...matched].sort((a, b) => {
        const [x, y] = [a[sort.col] as string | number, b[sort.col] as string | number];
        return x === y ? 0 : (x < y ? -1 : 1) * direction;
      });
    }
    if (this.maxRows !== undefined) matched = matched.slice(0, this.maxRows);

    if (this.wantsSingle) {
      return matched.length === 1 ? { data: matched[0], error: null } : { data: null, error: { message: "no rows found" } };
    }
    if (this.wantsMaybeSingle) {
      return { data: matched[0] ?? null, error: null };
    }
    return { data: matched, error: null };
  }
}

export type FakeSupabaseClient = { from: (table: string) => FakeQueryBuilder; tables: Tables };

export function createFakeSupabase(seed: Tables = {}): FakeSupabaseClient {
  const tables: Tables = structuredClone(seed);
  return {
    from: (table: string) => new FakeQueryBuilder(tables, table),
    tables,
  };
}
