import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../../lib/auth";
import { query } from "../../../../lib/db";
import { logAudit } from "../../../../lib/audit";
import { syncSheet } from "../../../../lib/sheetSync";
import records from "../../../../data/go-live-import.json";

// One-time, admin-only: deletes every existing property and imports the
// "Properties expected to go live" list. Needs confirm: "REPLACE ALL PROPERTIES".
export async function POST(req) {
  const session = await getServerSession(authOptions);
  if (!session || session.user?.role !== "admin") {
    return NextResponse.json({ error: "Admins only." }, { status: 403 });
  }
  const body = await req.json().catch(() => ({}));
  if (body.confirm !== "REPLACE ALL PROPERTIES") {
    return NextResponse.json({ error: 'Send {"confirm":"REPLACE ALL PROPERTIES"} to run this.' }, { status: 400 });
  }
  try {
    const actorEmail = session.user?.email;
    const actorRole = session.user?.role;
    const old = await query("SELECT id, data FROM properties");
    for (const row of old.rows) {
      await logAudit({ propertyId: row.id, actorEmail, actorRole, action: "import_delete", changes: row.data });
    }

    const now = new Date().toISOString();
    const ids = [];
    const datas = [];
    for (const r of records) {
      const id = randomUUID();
      ids.push(id);
      datas.push(JSON.stringify({ ...r, createdAt: now }));
    }
    // One statement: the delete and the insert succeed or fail together.
    await query(
      "WITH gone AS (DELETE FROM properties RETURNING id) INSERT INTO properties (id, data) SELECT * FROM unnest($1::text[], $2::jsonb[])",
      [ids, datas]
    );
    for (let i = 0; i < ids.length; i++) {
      await logAudit({ propertyId: ids[i], actorEmail, actorRole, action: "import_create", changes: records[i] });
    }

    await syncSheet();
    return NextResponse.json({ deleted: old.rows.length, created: ids.length });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
