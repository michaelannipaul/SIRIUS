require("dotenv").config();
const fs = require("fs");
const path = require("path");
const pool = require("./pool");
const { hashPassword } = require("../lib/auth");

async function setup() {
  const client = await pool.connect();
  try {
    const schemaPath = path.join(__dirname, "schema.sql");
    const schemaSql = fs.readFileSync(schemaPath, "utf8");
    await client.query("BEGIN");
    await client.query(schemaSql);

    // Seed users idempotently
    const nurseHash = hashPassword("nurse123");
    const techHash = hashPassword("tech123");

    await client.query(
      `INSERT INTO users (email, password_hash, name, role, department)
       VALUES ($1, $2, $3, 'nurse', $4)
       ON CONFLICT (email) DO NOTHING`,
      ["priya@sirius.hospital", nurseHash, "Priya Sen", "Floor 1"]
    );

    await client.query(
      `INSERT INTO users (email, password_hash, name, role, department)
       VALUES ($1, $2, $3, 'tech', $4)
       ON CONFLICT (email) DO NOTHING`,
      ["tech@sirius.hospital", techHash, "Biomedical tech", "Workshop"]
    );

    // Seed devices idempotently
    const seedDevices = [
      {
        id: "PUMP-014",
        type: "Infusion pump",
        status: "Ready",
        location: "Floor 2 ready bay",
        floor: 2,
        calibration_due: "2027-03-14",
        calibration_not_needed: false,
        cleaned_label: "Yesterday 20:10",
        held_by_name: null,
        last_expected_location: "Floor 2 ready bay",
        history: [
          ["Placed ready in Floor 2 ready bay", "Biomedical tech"],
          ["Cleaned and disinfected", "Biomedical tech"]
        ]
      },
      {
        id: "PUMP-021",
        type: "Infusion pump",
        status: "Ready",
        location: "Floor 3 ready bay",
        floor: 3,
        calibration_due: "2027-02-02",
        calibration_not_needed: false,
        cleaned_label: "Yesterday 18:45",
        held_by_name: null,
        last_expected_location: "Floor 3 ready bay",
        history: [
          ["Placed ready in Floor 3 ready bay", "Biomedical tech"],
          ["Cleaned and disinfected", "Biomedical tech"]
        ]
      },
      {
        id: "PUMP-009",
        type: "Infusion pump",
        status: "Calibration due",
        location: "Workshop",
        floor: 0,
        calibration_due: "2026-12-20",
        calibration_not_needed: false,
        cleaned_label: "Yesterday 16:00",
        held_by_name: null,
        last_expected_location: "Workshop",
        history: [
          ["Flagged calibration expired", "System"],
          ["Cleaned and disinfected", "Biomedical tech"]
        ]
      },
      {
        id: "PUMP-017",
        type: "Infusion pump",
        status: "In use",
        location: "Emergency dept",
        floor: 0,
        calibration_due: "2027-01-11",
        calibration_not_needed: false,
        cleaned_label: "Yesterday",
        held_by_name: "Emergency dept",
        last_expected_location: "Emergency dept",
        history: [["Taken to Emergency dept", "ED staff"]]
      },
      {
        id: "MON-006",
        type: "Patient monitor",
        status: "To be cleaned",
        location: "Soiled utility room",
        floor: 1,
        calibration_due: "2027-04-30",
        calibration_not_needed: false,
        cleaned_label: "Not yet",
        held_by_name: null,
        last_expected_location: "Soiled utility room",
        history: [["Returned to Soiled utility room", "Ward staff"]]
      },
      {
        id: "WHL-003",
        type: "Wheelchair",
        status: "Ready",
        location: "Floor 1 ready bay",
        floor: 1,
        calibration_due: null,
        calibration_not_needed: true,
        cleaned_label: "Yesterday 19:30",
        held_by_name: null,
        last_expected_location: "Floor 1 ready bay",
        history: [
          ["Placed ready in Floor 1 ready bay", "Biomedical tech"],
          ["Cleaned and disinfected", "Biomedical tech"]
        ]
      }
    ];

    for (const d of seedDevices) {
      const inserted = await client.query(
        `INSERT INTO devices (
           id, type, status, location, floor,
           calibration_due, calibration_not_needed, cleaned_label,
           held_by_name, last_expected_location
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [
          d.id,
          d.type,
          d.status,
          d.location,
          d.floor,
          d.calibration_due,
          d.calibration_not_needed,
          d.cleaned_label,
          d.held_by_name,
          d.last_expected_location
        ]
      );

      if (inserted.rowCount > 0) {
        for (const [action, actor] of d.history) {
          await client.query(
            `INSERT INTO device_history (device_id, action, actor_name) VALUES ($1,$2,$3)`,
            [d.id, action, actor]
          );
        }
      }
    }

    await client.query("COMMIT");
    console.log("[ReadyBay] Database schema & seed complete.");
    console.log("  Nurse account : priya@sirius.hospital / nurse123");
    console.log("  Tech account  : tech@sirius.hospital  / tech123");
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("[ReadyBay] Database setup failed:", err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

setup();
