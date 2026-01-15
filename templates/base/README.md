# TraceFlow Project

This is a TraceFlow-generated project that indexes Mantle contracts and serves event data over a REST API.

## Setup

1. Install dependencies:

```
npm install
```

2. Review `.env` and update values as needed.

3. Apply database migrations:

```
npm run migrate
```

4. Add a contract (from the TraceFlow CLI):

```
traceflow add-contract --name MyContract --address 0x... --abi ./abis/MyContract.json
```

To update config values:

```
traceflow config set --rpc-url https://rpc.sepolia.mantle.xyz --start-block latest --confirmations 2
```

To push settings live to the running API:

```
traceflow config push --from-env
```

To pull settings from the running API:

```
traceflow config pull --write
```

5. Run the indexer + API:

```
npm run dev
```

6. Open the dashboard:

```
http://localhost:3000
```

Tip: set `START_BLOCK=latest` to start indexing from the current block without backfill.
Use the dashboard “Runtime Settings” panel or `traceflow config set` to update RPC/chain/start block values.
Use the dashboard “Tracked Contracts” panel to paste name, address, and ABI.

## API endpoints

- `GET /health`
- `GET /status`
- `GET /metrics`
- `GET /logs`
- `GET /contracts`
- `POST /contracts`
- `GET /events?contract=...&event=...&fromBlock=...&toBlock=...&txHash=...&address=...&limit=...`
- `GET /tx/:hash`
- `GET /tx/:hash/receipt`
- `GET /address/:address/activity`
- `GET /settings`
- `PATCH /settings`

## Docker

```
docker compose up --build
```

Make sure `MANTLE_RPC_URL` is set in your environment or `.env` file.
