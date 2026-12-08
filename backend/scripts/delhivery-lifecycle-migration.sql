CREATE TABLE IF NOT EXISTS delhivery_notification_outbox (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_reference VARCHAR(160) NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  shipment_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(40) NOT NULL,
  channel VARCHAR(20) NOT NULL,
  template_reference VARCHAR(80) NOT NULL,
  delivery_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_notification_event (event_reference),
  KEY idx_delhivery_notification_order (order_id, event_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
