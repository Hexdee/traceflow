CREATE TABLE IF NOT EXISTS contracts (
  id serial PRIMARY KEY,
  name text NOT NULL,
  address text NOT NULL UNIQUE,
  abi_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS blocks (
  number bigint PRIMARY KEY,
  hash text NOT NULL,
  timestamp timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  hash text PRIMARY KEY,
  from_address text,
  to_address text,
  status boolean,
  gas_used bigint,
  block_number bigint REFERENCES blocks(number)
);

CREATE TABLE IF NOT EXISTS event_logs (
  id bigserial PRIMARY KEY,
  contract_id integer REFERENCES contracts(id),
  event_name text NOT NULL,
  tx_hash text NOT NULL,
  log_index integer NOT NULL,
  block_number bigint NOT NULL,
  args_jsonb jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tx_hash, log_index, contract_id)
);

CREATE INDEX IF NOT EXISTS event_logs_block_number_idx ON event_logs (block_number);
CREATE INDEX IF NOT EXISTS event_logs_event_name_idx ON event_logs (event_name);

CREATE TABLE IF NOT EXISTS sync_state (
  contract_id integer PRIMARY KEY REFERENCES contracts(id),
  last_indexed_block bigint NOT NULL
);
