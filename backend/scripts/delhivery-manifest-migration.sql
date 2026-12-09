-- Additive internal handover manifests. Replay-safe. Does not alter orders, payments, or inventory.

CREATE TABLE IF NOT EXISTS delhivery_manifests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  manifest_reference VARCHAR(80) NOT NULL,
  pickup_location VARCHAR(120) NOT NULL,
  shipping_mode ENUM('surface','express') NOT NULL,
  manifest_status VARCHAR(40) NOT NULL,
  prepared_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_manifest_reference (manifest_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_manifest_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  manifest_id BIGINT UNSIGNED NOT NULL,
  shipment_id BIGINT UNSIGNED NOT NULL,
  entry_status VARCHAR(40) NOT NULL,
  active_shipment_key BIGINT UNSIGNED
    GENERATED ALWAYS AS (
      CASE WHEN entry_status = 'active' THEN shipment_id ELSE NULL END
    ) STORED,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_manifest_active_shipment (active_shipment_key),
  KEY idx_delhivery_manifest_entry (manifest_id, shipment_id),
  CONSTRAINT fk_delhivery_manifest_entry_manifest
    FOREIGN KEY (manifest_id) REFERENCES delhivery_manifests(id),
  CONSTRAINT fk_delhivery_manifest_entry_shipment
    FOREIGN KEY (shipment_id) REFERENCES delhivery_shipments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_manifest_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  manifest_id BIGINT UNSIGNED NOT NULL,
  event_type VARCHAR(40) NOT NULL,
  detail VARCHAR(255) NOT NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_delhivery_manifest_event (manifest_id, created_at),
  CONSTRAINT fk_delhivery_manifest_event
    FOREIGN KEY (manifest_id) REFERENCES delhivery_manifests(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
