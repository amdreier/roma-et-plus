-- REP initial schema. Each marker delimits one trusted SQL statement.
-- Run only via migration runner; no legacy data import.

CREATE TABLE users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(32) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  password_hash VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  last_login_at DATETIME(6) NULL,
  login_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  auth_version INT UNSIGNED NOT NULL DEFAULT 0,
  identity_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  nation_id INT UNSIGNED NULL,
  state_id INT UNSIGNED NULL,
  UNIQUE KEY uq_users_username (username),
  KEY ix_users_nation (nation_id),
  KEY ix_users_state_nation (state_id,nation_id),
  CONSTRAINT ck_users_username CHECK (CHAR_LENGTH(username) BETWEEN 3 AND 32 AND NOT REGEXP_LIKE(username, '[^A-Za-z0-9_.-]', 'c')),
  CONSTRAINT ck_users_state_nation CHECK (state_id IS NULL OR nation_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE nations (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  identifier VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  display_name VARCHAR(80) NULL,
  leader_id INT UNSIGNED NOT NULL,
  color VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  invite_only TINYINT UNSIGNED NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_nations_identifier (identifier),
  UNIQUE KEY uq_nations_leader (leader_id),
  CONSTRAINT fk_nations_leader FOREIGN KEY (leader_id) REFERENCES users(id),
  CONSTRAINT ck_nations_identifier CHECK (CHAR_LENGTH(identifier) BETWEEN 1 AND 32 AND NOT REGEXP_LIKE(identifier, '[^a-z0-9_-]', 'c')),
  CONSTRAINT ck_nations_color CHECK (color IN ('black','dark_blue','dark_green','dark_aqua','dark_red','dark_purple','gold','gray','dark_gray','blue','green','aqua','red','light_purple','yellow','white') AND NOT REGEXP_LIKE(color, '[^a-z_]', 'c')),
  CONSTRAINT ck_nations_invite CHECK (invite_only IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE states (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nation_id INT UNSIGNED NOT NULL,
  identifier VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  display_name VARCHAR(80) NULL,
  leader_id INT UNSIGNED NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_states_id_nation (id,nation_id),
  UNIQUE KEY uq_states_nation_identifier (nation_id,identifier),
  UNIQUE KEY uq_states_leader (leader_id),
  CONSTRAINT fk_states_nation FOREIGN KEY (nation_id) REFERENCES nations(id),
  CONSTRAINT fk_states_leader FOREIGN KEY (leader_id) REFERENCES users(id),
  CONSTRAINT ck_states_identifier CHECK (CHAR_LENGTH(identifier) BETWEEN 1 AND 32 AND NOT REGEXP_LIKE(identifier, '[^a-z0-9_-]', 'c'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

ALTER TABLE users ADD CONSTRAINT fk_users_nation FOREIGN KEY (nation_id) REFERENCES nations(id),
  ADD CONSTRAINT fk_users_state_nation FOREIGN KEY (state_id,nation_id) REFERENCES states(id,nation_id);

-- rep:statement

CREATE TABLE minecraft_accounts (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  uuid BINARY(16) NOT NULL,
  username VARCHAR(16) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  verified_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  observed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_mc_uuid (uuid),
  KEY ix_mc_username (username),
  CONSTRAINT fk_mc_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT ck_mc_username CHECK (CHAR_LENGTH(username) BETWEEN 1 AND 16 AND NOT REGEXP_LIKE(username, '[^A-Za-z0-9_]', 'c'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE minecraft_logins (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  minecraft_uuid BINARY(16) NOT NULL,
  username VARCHAR(16) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  ip VARBINARY(16) NOT NULL,
  logged_in_at DATETIME(6) NOT NULL,
  ingested_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_mc_login_event (event_id),
  KEY ix_mc_login_uuid_time (minecraft_uuid,logged_in_at),
  KEY ix_mc_login_ip_time (ip,logged_in_at),
  KEY ix_mc_login_time (logged_in_at),
  CONSTRAINT ck_mc_login_ip CHECK (OCTET_LENGTH(ip) IN (4,16)),
  CONSTRAINT ck_mc_login_username CHECK (CHAR_LENGTH(username) BETWEEN 1 AND 16 AND NOT REGEXP_LIKE(username, '[^A-Za-z0-9_]', 'c'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE discord_accounts (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  discord_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  username VARCHAR(32) NOT NULL,
  verified_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  observed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_discord_id (discord_id),
  CONSTRAINT fk_discord_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT ck_discord_id CHECK (discord_id IS NULL OR (REGEXP_LIKE(discord_id, '^[1-9][0-9]{0,19}$', 'c') AND NOT REGEXP_LIKE(discord_id, '[^0-9]', 'c') AND (CHAR_LENGTH(discord_id) < 20 OR discord_id <= '18446744073709551615')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE sessions (
  token_hash BINARY(32) NOT NULL PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NOT NULL,
  auth_version INT UNSIGNED NOT NULL,
  KEY ix_sessions_user (user_id),
  KEY ix_sessions_expiry (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT ck_sessions_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE nation_join_requests (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  nation_id INT UNSIGNED NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY ix_requests_nation (nation_id),
  CONSTRAINT fk_requests_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_requests_nation FOREIGN KEY (nation_id) REFERENCES nations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE discord_verification_tokens (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  token_hash BINARY(32) NOT NULL,
  expected_username VARCHAR(32) NOT NULL,
  auth_version INT UNSIGNED NOT NULL,
  identity_revision BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_discord_verification_tokens_hash (token_hash),
  KEY ix_discord_verification_tokens_expiry (expires_at),
  CONSTRAINT fk_discord_verification_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT ck_discord_verification_tokens_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE minecraft_verification_tokens (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  token_hash BINARY(32) NOT NULL,
  expected_uuid BINARY(16) NOT NULL,
  expected_username VARCHAR(16) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  CONSTRAINT ck_mc_token_username CHECK (CHAR_LENGTH(expected_username) BETWEEN 1 AND 16 AND NOT REGEXP_LIKE(expected_username, '[^A-Za-z0-9_]', 'c')),
  auth_version INT UNSIGNED NOT NULL,
  identity_revision BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_minecraft_verification_tokens_hash (token_hash),
  KEY ix_minecraft_verification_tokens_expiry (expires_at),
  CONSTRAINT fk_minecraft_verification_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT ck_minecraft_verification_tokens_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE password_reset_tokens (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  token_hash BINARY(32) NOT NULL,
  source ENUM('discord','minecraft','operator') NOT NULL,
  auth_version INT UNSIGNED NOT NULL,
  identity_revision BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NOT NULL,
  UNIQUE KEY uq_password_reset_tokens_hash (token_hash),
  KEY ix_password_reset_tokens_expiry (expires_at),
  CONSTRAINT fk_password_reset_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT ck_password_reset_tokens_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE ip_access_leases (
  user_id INT UNSIGNED NOT NULL,
  ip BINARY(4) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  renewed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at DATETIME(6) NOT NULL,
  PRIMARY KEY (user_id,ip),
  KEY ix_leases_ip_expiry (ip,expires_at),
  KEY ix_leases_expiry (expires_at),
  CONSTRAINT fk_leases_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT ck_leases_time CHECK (renewed_at >= created_at AND expires_at > renewed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE domain_mutex (
  name VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE deployment_state (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  generation BINARY(16) NOT NULL,
  CONSTRAINT ck_deployment_singleton CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE integration_targets (
  service ENUM('minecraft','discord','firewall') NOT NULL PRIMARY KEY,
  mode ENUM('disabled','observe','managed') NOT NULL DEFAULT 'disabled',
  desired_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  applied_revision BIGINT UNSIGNED NULL,
  applied_generation BINARY(16) NULL,
  observed_at DATETIME(6) NULL,
  agent_instance_id BINARY(16) NULL,
  firewall_observed_leases JSON NULL,
  next_attempt_at DATETIME(6) NULL,
  last_success_at DATETIME(6) NULL,
  last_error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  CONSTRAINT ck_target_applied_pair CHECK ((applied_revision IS NULL) = (applied_generation IS NULL)),
  CONSTRAINT ck_target_applied_revision CHECK (applied_revision IS NULL OR (applied_revision <= desired_revision AND observed_at IS NOT NULL)),
  CONSTRAINT ck_target_firewall_evidence CHECK (service <> 'firewall' OR applied_revision IS NULL OR (agent_instance_id IS NOT NULL AND firewall_observed_leases IS NOT NULL)),
  CONSTRAINT ck_target_firewall_fields CHECK (service = 'firewall' OR (agent_instance_id IS NULL AND firewall_observed_leases IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE integration_outbox (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  service ENUM('minecraft','discord','firewall') NOT NULL,
  kind ENUM('reconcile','whitelist_role') NOT NULL,
  revision BIGINT UNSIGNED NULL,
  payload JSON NOT NULL,
  origin_trace_id BINARY(16) NOT NULL,
  state ENUM('pending','running','done','blocked') NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  next_attempt_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  claim_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  claim_until DATETIME(6) NULL,
  finished_at DATETIME(6) NULL,
  error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  KEY ix_outbox_pending (service,state,next_attempt_at,id),
  KEY ix_outbox_claim (state,claim_until),
  CONSTRAINT ck_outbox_kind CHECK ((kind = 'reconcile' AND revision IS NOT NULL) OR (kind = 'whitelist_role' AND service = 'discord' AND revision IS NULL)),
  CONSTRAINT ck_outbox_claim CHECK ((state = 'running' AND claim_id IS NOT NULL AND claim_until IS NOT NULL) OR (state <> 'running' AND claim_id IS NULL AND claim_until IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE discord_nation_resources (
  nation_id INT UNSIGNED NOT NULL PRIMARY KEY,
  identifier VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  text_channel_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  voice_channel_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  phase ENUM('provisioning','active','retiring','retired','blocked') NOT NULL DEFAULT 'provisioning',
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_resources_role (role_id),
  UNIQUE KEY uq_resources_text (text_channel_id),
  UNIQUE KEY uq_resources_voice (voice_channel_id),
  CONSTRAINT ck_resources_identifier CHECK (CHAR_LENGTH(identifier) BETWEEN 1 AND 32 AND NOT REGEXP_LIKE(identifier, '[^a-z0-9_-]', 'c')),
  CONSTRAINT ck_resources_role_id CHECK (role_id IS NULL OR (REGEXP_LIKE(role_id, '^[1-9][0-9]{0,19}$', 'c') AND NOT REGEXP_LIKE(role_id, '[^0-9]', 'c') AND (CHAR_LENGTH(role_id) < 20 OR role_id <= '18446744073709551615'))),
  CONSTRAINT ck_resources_text_channel_id CHECK (text_channel_id IS NULL OR (REGEXP_LIKE(text_channel_id, '^[1-9][0-9]{0,19}$', 'c') AND NOT REGEXP_LIKE(text_channel_id, '[^0-9]', 'c') AND (CHAR_LENGTH(text_channel_id) < 20 OR text_channel_id <= '18446744073709551615'))),
  CONSTRAINT ck_resources_voice_channel_id CHECK (voice_channel_id IS NULL OR (REGEXP_LIKE(voice_channel_id, '^[1-9][0-9]{0,19}$', 'c') AND NOT REGEXP_LIKE(voice_channel_id, '[^0-9]', 'c') AND (CHAR_LENGTH(voice_channel_id) < 20 OR voice_channel_id <= '18446744073709551615')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

CREATE TABLE discord_resource_intents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nation_id INT UNSIGNED NOT NULL,
  kind ENUM('role','text','voice') NOT NULL,
  nonce CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state ENUM('prepared','attempted','resolved','blocked') NOT NULL DEFAULT 'prepared',
  resource_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_intents_nonce (nonce),
  KEY ix_intents_nation_kind (nation_id,kind,state),
  CONSTRAINT fk_intents_resource FOREIGN KEY (nation_id) REFERENCES discord_nation_resources(nation_id),
  CONSTRAINT ck_intents_resource_id CHECK (resource_id IS NULL OR (REGEXP_LIKE(resource_id, '^[1-9][0-9]{0,19}$', 'c') AND NOT REGEXP_LIKE(resource_id, '[^0-9]', 'c') AND (CHAR_LENGTH(resource_id) < 20 OR resource_id <= '18446744073709551615'))),
  CONSTRAINT ck_intents_resolved CHECK (state <> 'resolved' OR resource_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- rep:statement

INSERT INTO domain_mutex (name) VALUES ('membership'), ('lease_admission');

-- rep:statement

INSERT INTO deployment_state (id,generation) VALUES (1, UNHEX(CONCAT(HEX(RANDOM_BYTES(6)), '4', SUBSTRING(HEX(RANDOM_BYTES(2)), 2), '8', SUBSTRING(HEX(RANDOM_BYTES(8)), 2))));

-- rep:statement

INSERT INTO integration_targets (service) VALUES ('minecraft'), ('discord'), ('firewall');
