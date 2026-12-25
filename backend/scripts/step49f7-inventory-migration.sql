-- STEP49-F7 consolidated additive inventory migration package.
-- Owner-approved production execution only. This file is the only authorized migration.
-- STEP49-D and STEP49-F4 migration packages are prohibited for production execution.
-- Adds nullable posting_identity VARCHAR(160) and unique index on inventory_stock_movements.
-- Initializes exactly one Active Warehouse location without hardcoding a new location ID.
-- Preserves MAIN_STORE exactly. Does not create a Godown location.
-- Does not modify stock quantities, reservations, website stock, UOM configurations, or historical rows.
-- Does not use INSERT IGNORE.
-- MariaDB DDL implicit-commits. Re-run this same package to recover a detected partial apply.

DELIMITER $$

DROP PROCEDURE IF EXISTS step49f7_apply_additive_migration $$

CREATE PROCEDURE step49f7_apply_additive_migration()
BEGIN
  DECLARE v_count INT DEFAULT 0;
  DECLARE v_main INT DEFAULT 0;
  DECLARE v_shop_active INT DEFAULT 0;
  DECLARE v_warehouse_exact INT DEFAULT 0;
  DECLARE v_conflict INT DEFAULT 0;
  DECLARE v_type VARCHAR(64) DEFAULT NULL;
  DECLARE v_nullable VARCHAR(8) DEFAULT NULL;
  DECLARE v_index_non_unique INT DEFAULT NULL;
  DECLARE v_index_column VARCHAR(64) DEFAULT NULL;

  IF DATABASE() IS NULL OR DATABASE() = '' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: database is not selected';
  END IF;

  SELECT COUNT(*) INTO v_count
    FROM information_schema.TABLES
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'inventory_stock_movements';
  IF v_count <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: inventory_stock_movements is required';
  END IF;

  SELECT COUNT(*) INTO v_count
    FROM information_schema.TABLES
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'inventory_locations';
  IF v_count <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: inventory_locations is required';
  END IF;

  SELECT COUNT(*) INTO v_count
    FROM information_schema.TABLES
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'inventory_order_movements';
  IF v_count > 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: inventory_order_movements must remain absent';
  END IF;

  SELECT COUNT(*) INTO v_count
    FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'inventory_locations'
     AND COLUMN_NAME = 'normalized_name';
  IF v_count <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: inventory_locations.normalized_name is required';
  END IF;

  SELECT COUNT(*) INTO v_main
    FROM inventory_locations
   WHERE id = 1
     AND code = 'MAIN_STORE'
     AND name = 'Main Store'
     AND normalized_name = 'mainstore'
     AND stock_bucket = 'shop'
     AND website_eligible = 1
     AND status = 'Active';
  IF v_main <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: MAIN_STORE location is missing or changed';
  END IF;

  SELECT COUNT(*) INTO v_shop_active
    FROM inventory_locations
   WHERE stock_bucket = 'shop'
     AND status = 'Active';
  IF v_shop_active <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: exactly one Active shop location is required';
  END IF;

  SELECT COUNT(*) INTO v_conflict
    FROM inventory_locations
   WHERE LOWER(code) = 'godown'
      OR LOWER(name) = 'godown'
      OR LOWER(normalized_name) = 'godown'
      OR LOWER(stock_bucket) = 'godown';
  IF v_conflict > 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: Godown location is not part of this migration';
  END IF;

  SELECT COUNT(*) INTO v_warehouse_exact
    FROM inventory_locations
   WHERE code = 'WAREHOUSE'
     AND name = 'Warehouse'
     AND normalized_name = 'warehouse'
     AND stock_bucket = 'warehouse'
     AND website_eligible = 0
     AND status = 'Active';

  SELECT COUNT(*) INTO v_conflict
    FROM inventory_locations
   WHERE (
           code = 'WAREHOUSE'
        OR name = 'Warehouse'
        OR normalized_name = 'warehouse'
        OR stock_bucket = 'warehouse'
         )
     AND NOT (
           code = 'WAREHOUSE'
       AND name = 'Warehouse'
       AND normalized_name = 'warehouse'
       AND stock_bucket = 'warehouse'
       AND website_eligible = 0
       AND status = 'Active'
         );
  IF v_conflict > 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: conflicting warehouse location configuration';
  END IF;

  IF v_warehouse_exact > 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: duplicate Warehouse location rows';
  END IF;

  SELECT COUNT(*) INTO v_count
    FROM inventory_locations
   WHERE stock_bucket = 'warehouse'
     AND status = 'Active';
  IF v_count > 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: duplicate Active warehouse locations';
  END IF;

  SELECT COUNT(*) INTO v_count
    FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'inventory_stock_movements'
     AND COLUMN_NAME = 'posting_identity';
  IF v_count = 0 THEN
    ALTER TABLE inventory_stock_movements
      ADD COLUMN posting_identity VARCHAR(160) NULL AFTER reason;
  ELSE
    SELECT COLUMN_TYPE, IS_NULLABLE
      INTO v_type, v_nullable
      FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'inventory_stock_movements'
       AND COLUMN_NAME = 'posting_identity'
     LIMIT 1;
    IF LOWER(v_type) <> 'varchar(160)' OR v_nullable <> 'YES' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: posting_identity shape is incompatible';
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_count
    FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'inventory_stock_movements'
     AND INDEX_NAME = 'uq_inventory_stock_movement_posting_identity';
  IF v_count = 0 THEN
    ALTER TABLE inventory_stock_movements
      ADD UNIQUE KEY uq_inventory_stock_movement_posting_identity (posting_identity);
  ELSE
    SELECT NON_UNIQUE, COLUMN_NAME
      INTO v_index_non_unique, v_index_column
      FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'inventory_stock_movements'
       AND INDEX_NAME = 'uq_inventory_stock_movement_posting_identity'
     ORDER BY SEQ_IN_INDEX
     LIMIT 1;
    IF v_index_non_unique <> 0 OR v_index_column <> 'posting_identity' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: posting_identity unique index is incompatible';
    END IF;
    SELECT COUNT(*) INTO v_count
      FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'inventory_stock_movements'
       AND INDEX_NAME = 'uq_inventory_stock_movement_posting_identity';
    IF v_count <> 1 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: posting_identity unique index is incompatible';
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_warehouse_exact
    FROM inventory_locations
   WHERE code = 'WAREHOUSE'
     AND name = 'Warehouse'
     AND normalized_name = 'warehouse'
     AND stock_bucket = 'warehouse'
     AND website_eligible = 0
     AND status = 'Active';
  IF v_warehouse_exact = 0 THEN
    INSERT INTO inventory_locations
      (code, name, normalized_name, stock_bucket, website_eligible, status)
    VALUES
      ('WAREHOUSE', 'Warehouse', 'warehouse', 'warehouse', 0, 'Active');
  END IF;

  SELECT COUNT(*) INTO v_main
    FROM inventory_locations
   WHERE id = 1
     AND code = 'MAIN_STORE'
     AND name = 'Main Store'
     AND normalized_name = 'mainstore'
     AND stock_bucket = 'shop'
     AND website_eligible = 1
     AND status = 'Active';
  IF v_main <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: MAIN_STORE changed during migration';
  END IF;

  SELECT COUNT(*) INTO v_shop_active
    FROM inventory_locations
   WHERE stock_bucket = 'shop'
     AND status = 'Active';
  SELECT COUNT(*) INTO v_count
    FROM inventory_locations
   WHERE stock_bucket = 'warehouse'
     AND status = 'Active'
     AND code = 'WAREHOUSE'
     AND name = 'Warehouse'
     AND normalized_name = 'warehouse'
     AND website_eligible = 0;
  IF v_shop_active <> 1 OR v_count <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'STOP: Shop and Warehouse location uniqueness failed';
  END IF;
END $$

DELIMITER ;

CALL step49f7_apply_additive_migration();

DROP PROCEDURE IF EXISTS step49f7_apply_additive_migration;
