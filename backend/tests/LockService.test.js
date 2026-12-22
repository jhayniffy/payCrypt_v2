const LockService = require('../services/LockService');

describe('LockService distributed locking for payment processing', () => {
  let lockService;
  let redisClient;

  beforeEach(() => {
    redisClient = {
      set: jest.fn(),
      del: jest.fn(),
      get: jest.fn(),
      eval: jest.fn(),
    };
    lockService = new LockService(redisClient);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('two concurrent requests for the same payment: only one proceeds, the other fails gracefully', async () => {
    const paymentId = 'payment-123';
    const lockKey = `lock:payment:${paymentId}`;
    let lockHeld = false;

    redisClient.set.mockImplementation(async (key, value, options) => {
      if (key !== lockKey) return 'OK';
      if (lockHeld) return null;
      lockHeld = true;
      return 'OK';
    });

    redisClient.del.mockImplementation(async (key) => {
      if (key === lockKey) lockHeld = false;
      return 1;
    });

    const results = await Promise.allSettled([
      lockService.withLock(lockKey, async () => 'processed-1'),
      lockService.withLock(lockKey, async () => 'processed-2'),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(Error);
    expect(redisClient.set).toHaveBeenCalledTimes(2);
  });

  test('lock is released after the operation completes (no lock leak)', async () => {
    const lockKey = 'lock:payment:payment-456';
    redisClient.set.mockResolvedValue('OK');
    redisClient.del.mockResolvedValue(1);

    const result = await lockService.withLock(lockKey, async () => 'done');

    expect(result).toBe('done');
    expect(redisClient.set).toHaveBeenCalledWith(
      lockKey,
      expect.any(String),
      expect.objectContaining({ NX: true, PX: expect.any(Number) })
    );
    expect(redisClient.del).toHaveBeenCalledWith(lockKey);
  });

  test('stale lock (Redis key expires) allows the next request to acquire the lock cleanly', async () => {
    const lockKey = 'lock:payment:payment-789';
    let lockHeld = true;

    redisClient.set.mockImplementation(async (key) => {
      if (key !== lockKey) return 'OK';
      if (lockHeld) return null;
      lockHeld = true;
      return 'OK';
    });

    redisClient.del.mockImplementation(async (key) => {
      if (key === lockKey) lockHeld = false;
      return 1;
    });

    // Simulate Redis TTL expiry of the stale lock
    lockHeld = false;

    const result = await lockService.withLock(lockKey, async () => 'acquired-after-expiry');

    expect(result).toBe('acquired-after-expiry');
    expect(redisClient.set).toHaveBeenCalledWith(
      lockKey,
      expect.any(String),
      expect.objectContaining({ NX: true, PX: expect.any(Number) })
    );
    expect(redisClient.del).toHaveBeenCalledWith(lockKey);
  });

  test('lock acquisition fails when Redis is down: operation fails safely, not silently', async () => {
    const lockKey = 'lock:payment:payment-999';
    redisClient.set.mockRejectedValue(new Error('Redis connection refused'));

    await expect(
      lockService.withLock(lockKey, async () => 'should-not-run')
    ).rejects.toThrow('Redis connection refused');

    expect(redisClient.del).not.toHaveBeenCalled();
  });
});
