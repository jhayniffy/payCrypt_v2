# Core Payment Processing System - Stellar Network

## Overview

This document describes the core payment processing system for @tag-to-@tag transfers on the Stellar network. The system provides secure, atomic transaction handling with comprehensive validation, error handling, and multi-signature support.

## Architecture

### Components

1. **PaymentService** (`services/PaymentService.js`)
   - Core payment orchestration and processing
   - Stellar network interaction
   - Transaction validation and creation
   - Balance checking with retry logic
   - Multi-signature account support

2. **TagService** (`services/TagService.js`)
   - @tag resolution to Stellar addresses
   - Tag management and validation

3. **Transaction Model** (`models/Transaction.js`)
   - Transaction record storage and retrieval
   - Transaction history queries

4. **Transaction Controller** (`controllers/transactionController.js`)
   - HTTP endpoint handlers
   - Request validation
   - Response formatting

5. **Payment Schemas** (`schemas/payment.js`)
   - Joi validation schemas
   - Request/response validation

6. **LockService** (`services/LockService.js`)
   - Distributed locking via Redis
   - Prevents race conditions in concurrent payment processing

## Payment Flow

### Step-by-Step Process

```
1. Validate Payment Parameters
   ├─ Check required fields
   ├─ Validate tag format (3-20 alphanumeric)
   ├─ Validate amount (min: 0.00001, max: 1,000,000 XLM)
   ├─ Validate asset code format
   └─ Validate memo length (max 28 chars)

2. Resolve @tags to Stellar Addresses
   ├─ Query stellar_tags table
   ├─ Verify both addresses exist
   └─ Ensure sender ≠ recipient

3. Get Token Information
   ├─ Query tokens table
   └─ Retrieve current price for USD conversion

4. Check Sender Balance
   ├─ Load account from Stellar network
   ├─ Calculate total cost (amount + fee)
   ├─ Verify sufficient balance
   └─ Retry on network errors (max 3 attempts)

5. Verify Recipient Account
   ├─ Load recipient account from network
   └─ Ensure account exists

6. Create Transaction Record (Pending)
   ├─ Generate unique reference ID
   ├─ Store in database with pending status
   └─ Begin database transaction

7. Create Stellar Transaction
   ├─ Load sender account sequence number
   ├─ Check multi-signature requirements
   ├─ Build payment operation
   ├─ Add memo if provided
   └─ Sign with all provided secret keys

8. Submit to Stellar Network
   ├─ Submit signed transaction
   ├─ Retry on network errors (exponential backoff)
   └─ Retrieve transaction hash

9. Update Transaction Record
   ├─ Set status to completed
   ├─ Store transaction hash
   ├─ Record timestamp
   └─ Commit database transaction

10. Return Success Response
    └─ Include transaction ID, hash, and details
```

## Distributed Locking Strategy

Concurrent payment requests for the same transaction can race and cause double-spend or duplicate processing. `LockService` guards the critical section of payment processing with a Redis-backed distributed lock.

### Lock Lifecycle

1. **Acquire** — Before processing a payment, the worker acquires a lock keyed by the payment/transaction identifier (e.g. `lock:payment:<referenceId>`). Acquisition uses Redis `SET key value NX PX <ttl>` so only one worker can hold the lock at a time.
2. **Execute** — The lock holder performs the payment flow (balance check, Stellar submission, DB update).
3. **Release** — On completion (success or failure), the lock is released in a `finally` block so no lock leaks. Release is ownership-checked (compare-and-delete) so a worker cannot release another worker's lock.
4. **TTL / Stale Locks** — Every lock has a finite TTL. If a worker crashes before releasing, the Redis key expires and the next request can acquire the lock cleanly instead of deadlocking.

### Failure Semantics

- **Contention** — A second concurrent request for the same payment either waits for the lock or fails gracefully (e.g. `409 Conflict` / retryable error); it never proceeds in parallel with the lock holder.
- **Redis unavailable** — If lock acquisition fails because Redis is down, the operation fails safely with an explicit error rather than proceeding unlocked. Payments are never processed silently without a lock.

### Test Coverage

Distributed lock behavior is verified by tests covering:

- Two concurrent requests for the same payment — only one proceeds; the other waits or fails gracefully.
- Lock release after the operation completes — no lock leak.
- Stale lock (Redis key expires) — the next request acquires the lock cleanly.
- Lock acquisition failure (Redis down) — the operation fails safely, not silently.

## API Endpoints

### Process Payment

**POST** `/api/transactions/payment`

Requires authentication. Processes a @tag-to-@tag payment on Stellar network.

#### Request Body

```json
{
  "senderTag": "alice",
  "recipientTag": "bob",
  "amount": 100.5,
  "asset": "XLM",
  "assetIssuer": null,
  "memo": "Payment for services",
  "senderSecret": "SXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
  "additionalSecrets": []
}
```

#### Parameters

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| senderTag | string | Yes | Sender @tag (3-20 alphanumeric) |
| recipientTag | string | Yes | Recipient @tag (3-20 alphanumeric) |
| amount | number | Yes | Amount to send (0.00001 - 1,000,000) |
| asset | string | No | Asset code (default: 'XLM') |
| assetIssuer | string | No | Stellar address of asset issuer (required for custom assets) |
| memo | string | No | Payment memo (max 28 characters) |
| senderSecret | string | Yes | Sender's Stellar secret key |
| additionalSecrets | array | No | Additional secret keys for multi-signature |

#### Response (Success)

```json
{
  "success": true,
  "message": "Payment processed successfully",
  "data": {
    "transactionId": 12345,
    "txHash": "abc123def456...",
    "ledger": 47291847,
    "amount": 100.5,
    "fee": 0.10050,
    "asset": "XLM",
    "senderTag": "alice",
    "recipientTag": "bob",
    "timestamp": "2024-01-23T10:30:45Z"
  }
}
```

#### Response (Error)

```json
{
  "success": false,
  "error": "Insufficient funds. Balance: 50 XLM, required: 100.60050 XLM"
}
```

#### Status Codes

- `201` - Payment processed successfully
- `400` - Validation error or payment failed
- `402` - Insufficient funds
- `403` - Unauthorized
- `404` - Tag not found
- `409` - Payment already in progress (lock contention)
- `503` - Network error (Stellar network unavailable)

### Get Payment Limits

**GET** `/api/transactions/payment/limits`

Retrieves payment limits and configuration.

#### Response

```json
{
  "success": true,
  "data": {
    "maxAmount": 1000000,
    "minAmount": 0.00001,
    "baseFeePercentage": 0.1,
    "minFee": 0.00001
  }
}
```

### Get Payment History

**GET** `/api/transactions/tag/:tag/history`

Retrieves transaction history for a @tag.

#### Query Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| limit | number | 20 | Results per page (1-100) |
| offset | number | 0 | Pagination offset |
| from | string | null | Start date (ISO 8601) |
| to | string | null | End date (ISO 8601) |
| type | string | null | Filter by type (payment, credit, debit) |
| sortBy | string | created_at | Sort field |
| sortOrder | string | desc | Sort order (asc, desc) |

#### Response

```json
{
  "success": true,
  "data": [
    {
      "id": 12345,
      "user_tag": "alice",
      "type": "payment",
      "status": "completed",
      "amount": 100.5,
      "usd_value": 2010.5,
      "from_address": "GXXXXXXX...",
      "to_address": "GYYYYYYY...",
      "tx_hash": "abc123def456...",
      "description": "Payment for services",
      "created_at": "2024-01-23T10:30:45Z"
    }
  ],
  "count": 1
}
```

### Download Transaction Receipt

**GET** `/api/transactions/:id/receipt`

Downloads a PDF receipt for a completed transaction owned by the authenticated user.

#### Response

- Content type: `application/pdf`
- Content disposition: `attachment; filename="receipt-{id}.pdf"`

#### Status Codes

- `200` - Receipt generated and returned as PDF
- `400` - Transaction exists but is not completed
- `403` - Authenticated user does not own the transaction
- `404` - Transaction not found
- `500` - Receipt generation failed

## Fee Calculation

The system calculates fees as follows:

```
baseFee = max(amount * 0.1%, 0.00001 XLM)
networkFee = 0.00001 XLM (Stellar base fee)
totalFee = baseFee + networkFee
```

### Example

For a 100 XLM payment:
- Base fee: 100 × 0.001 = 0.1 XLM
- Network fee: 0.00001 XLM
- Total fee: 0.10001 XLM
- Total cost: 100.10001 XLM

## Validation Rules

### Tag Format
- Length: 3-20 characters
- Characters: alphanumeric + underscore
- Case-insensitive (stored lowercase)
- Pattern: `/^[a-zA-Z0-9_]{3,20}$/`

### Amount
- Minimum: 0.00001 XLM
- Maximum: 1,000,000 XLM
- Precision: 7 decimal places

### Asset Code
- Length: 1-12 characters
- Characters: uppercase alphanumeric
- Pattern: `/^[A-Z0-9]{1,12}$/`

### Stellar Address
- Format: Public key starting with 'G' followed by 55 alphanumeric characters
- Pattern: `/^G[A-Z0-9]{55}$/`

### Secret Key
- Format: Secret key starting with 'S' followed by 55 alphanumeric characters
- Pattern: `/^S[A-Z0-9]{55}$/`

### Memo
- Maximum length: 28 characters
- Type: Text memo

## Error Handling

### Network Errors

The system implements exponential backoff retry logic for network errors:

```
Retry Attempts: 3
Initial Delay: 1000ms
Backoff: exponential (2^n)
Max Delay: 10000ms
Jitter: ±1000ms
```

Network errors include:
- Connection timeouts
- DNS resolution failures
- Connection resets
- Socket errors

### Validation Errors

Validation errors return `400` status with detailed error messages:

```json
{
  "error": "Validation failed",
  "details": [
    {
      "field": "amount",
      "message": "Amount must be greater than 0"
    }
  ]
}
```

### Business Logic Errors

- **Insufficient Funds** (402): Balance < total cost
- **Tag Not Found** (404): Sender or recipient @tag does not exist
- **Payment In Progress** (409): Another worker holds the distributed lock for this payment
- **Lock Unavailable** (503): Redis unavailable; payment aborted safely rather than processed unlocked
