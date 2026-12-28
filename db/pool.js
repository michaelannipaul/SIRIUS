const dns = require("dns");
const { Pool } = require("pg");

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error(
    "[ReadyBay] Missing DATABASE_URL. Copy .env.example to .env and add your Neon PostgreSQL connection string."
  );
  process.exit(1);
}

const isLocal =
  connectionString.includes("localhost") || connectionString.includes("127.0.0.1");

// Fallback DNS resolver ONLY for local Windows Wi-Fi routers that refuse Neon DNS lookups
// Never override DNS on Render/cloud hosting where native DNS is fast and reliable
if (!isLocal && !process.env.RENDER) {
  const origLookup = dns.lookup.bind(dns);
  const publicResolver = new dns.Resolver();
  publicResolver.setServers(["8.8.8.8", "1.1.1.1"]);

  dns.lookup = function safeLookup(hostname, options, callback) {
    let opts = options;
    let cb = callback;
    if (typeof opts === "function") {
      cb = opts;
      opts = {};
    }
    origLookup(hostname, opts, (err, address, family) => {
      if (!err) return cb(null, address, family);
      publicResolver.resolve4(hostname, (err4, addresses) => {
        if (err4 || !addresses || !addresses.length) return cb(err);
        if (opts && opts.all) {
          return cb(null, addresses.map((addr) => ({ address: addr, family: 4 })));
        }
        return cb(null, addresses[0], 4);
      });
    });
  };
}

const pool = new Pool({
  connectionString,
  ssl: isLocal ? false : { rejectUnauthorized: true },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000
});

pool.on("error", (err) => {
  console.error("[ReadyBay] Unexpected PostgreSQL pool error:", err.message);
});

module.exports = pool;
