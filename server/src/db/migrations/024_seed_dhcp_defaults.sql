-- Seed sensible DHCP option defaults
INSERT OR IGNORE INTO dhcp_option_defaults (option_code, value, updated_at)
VALUES
  (51, '3600', datetime('now')),
  (42, '23.152.160.74,198.46.254.130,23.186.168.133,172.232.15.202', datetime('now'));
