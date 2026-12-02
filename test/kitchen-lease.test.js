const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { kitchenBoardMap, kitchenBoards } = require('../src/kitchen-boards');
const { claim, release, withLease } = require('../src/kitchen-lease');

let envBackup = {};
let tempConfigPath = '';

function saveEnv() {
  envBackup = {
    KITCHEN_BOARDS: process.env.KITCHEN_BOARDS,
  };
}

function restoreEnv() {
  if (envBackup.KITCHEN_BOARDS === undefined) {
    delete process.env.KITCHEN_BOARDS;
  } else {
    process.env.KITCHEN_BOARDS = envBackup.KITCHEN_BOARDS;
  }
}

function createStubServer(port, responseHandler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        const handler = responseHandler(req, res, body);
        if (handler) {
          handler();
        }
      });
    });
    server.listen(port, () => {
      resolve(server);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (server) {
      server.close(() => resolve());
    } else {
      resolve();
    }
  });
}

// Helper to write a temporary kitchen.json
function writeTempConfig(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-test-'));
  tempConfigPath = path.join(dir, 'kitchen.json');
  fs.writeFileSync(tempConfigPath, JSON.stringify(content));
  return dir;
}

// Helper to read a temporary kitchen.json
function readTempConfig() {
  if (fs.existsSync(tempConfigPath)) {
    return JSON.parse(fs.readFileSync(tempConfigPath, 'utf8'));
  }
  return null;
}

// Helper to remove temp config
function cleanupTempConfig() {
  if (tempConfigPath) {
    try {
      const dir = path.dirname(tempConfigPath);
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      // ignore
    }
    tempConfigPath = '';
  }
}

test('kitchenBoardMap: parses "tesla=http://a:1,rtx=http://b:2" into {tesla:"http://a:1", rtx:"http://b:2"}', async () => {
  saveEnv();
  try {
    process.env.KITCHEN_BOARDS = 'tesla=http://a:1,rtx=http://b:2';
    const map = kitchenBoardMap();
    assert.deepEqual(map, { tesla: 'http://a:1', rtx: 'http://b:2' });
  } finally {
    restoreEnv();
  }
});

test('kitchenBoardMap: an entry with no "=" uses the url as its own key', async () => {
  saveEnv();
  try {
    process.env.KITCHEN_BOARDS = 'http://a:1,http://b:2';
    const map = kitchenBoardMap();
    assert.deepEqual(map, { 'http://a:1': 'http://a:1', 'http://b:2': 'http://b:2' });
  } finally {
    restoreEnv();
  }
});

test('kitchenBoardMap: returns {} when KITCHEN_BOARDS is empty/absent and no config file resolves', async () => {
  saveEnv();
  try {
    delete process.env.KITCHEN_BOARDS;
    // Point homedir at an empty temp dir so no real ~/.lanllm/kitchen.json
    // can resolve. os.homedir() reads USERPROFILE on Windows, HOME on POSIX.
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-'));
    const oldHome = process.env.HOME, oldUP = process.env.USERPROFILE;
    process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;
    let map;
    try { map = kitchenBoardMap(); }
    finally {
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
      if (oldUP === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldUP;
    }
    assert.deepEqual(map, {});
  } finally {
    restoreEnv();
  }
});

test('kitchenBoardMap: picks up a CHANGED KITCHEN_BOARDS on a second call (proves it does not cache)', async () => {
  saveEnv();
  try {
    process.env.KITCHEN_BOARDS = 'a=http://1';
    const map1 = kitchenBoardMap();
    assert.deepEqual(map1, { a: 'http://1' });

    process.env.KITCHEN_BOARDS = 'b=http://2';
    const map2 = kitchenBoardMap();
    assert.deepEqual(map2, { b: 'http://2' });
  } finally {
    restoreEnv();
  }
});

test('claim returns granted:true and the id when the stub replies 200 {"granted":true,"lease":{"id":"7"}}', async () => {
  saveEnv();
  let server;
  try {
    const map = { mybox: 'http://localhost:0' };
    // We need to mock the map or use env. Let's use env for simplicity in this test block
    // But wait, kitchenBoardMap reads env. So we set env.
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ granted: true, lease: { id: '7' } }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    // Update the env to point to the actual port
    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    // Clear cache if any (kitchenBoardMap doesn't cache, but let's be sure)
    const result = await claim('mybox', { who: 'test', task: 't', estSeconds: 10 });
    assert.equal(result.granted, true);
    assert.equal(result.id, '7');
    assert.equal(result.reachable, true);
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('claim returns granted:false with holder and etaSeconds when the stub replies 409', async () => {
  saveEnv();
  let server;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
          granted: false, 
          state: 'busy', 
          holder: 'someone', 
          etaSeconds: 42, 
          recommend: 'haiku' 
        }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const result = await claim('mybox', { who: 'test', task: 't', estSeconds: 10 });
    assert.equal(result.granted, false);
    assert.equal(result.reachable, true);
    assert.equal(result.state, 'busy');
    assert.equal(result.holder, 'someone');
    assert.equal(result.etaSeconds, 42);
    assert.equal(result.recommend, 'haiku');
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('claim returns reachable:false for a box name that is not in the map at all', async () => {
  saveEnv();
  try {
    process.env.KITCHEN_BOARDS = 'otherbox=http://localhost:12345';
    const result = await claim('unknownbox', { who: 'test', task: 't', estSeconds: 10 });
    assert.equal(result.granted, false);
    assert.equal(result.reachable, false);
    assert.ok(result.error);
  } finally {
    restoreEnv();
  }
});

test('claim returns reachable:false when the board port is closed (nothing listening)', async () => {
  saveEnv();
  try {
    // Use a port that is likely not listening
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:19876';
    const result = await claim('mybox', { who: 'test', task: 't', estSeconds: 10 });
    assert.equal(result.granted, false);
    assert.equal(result.reachable, false);
    assert.ok(result.error);
  } finally {
    restoreEnv();
  }
});

test('release returns true on a 200 {"released":true}', async () => {
  saveEnv();
  let server;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/release') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ released: true }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const result = await release('mybox', 'some-id');
    assert.equal(result, true);
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('release returns false when the board is unreachable, and does not throw', async () => {
  saveEnv();
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:19877';
    const result = await release('mybox', 'some-id');
    assert.equal(result, false);
  } finally {
    restoreEnv();
  }
});

test('withLease runs work and returns its value when the lease is granted', async () => {
  saveEnv();
  let server;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ granted: true, lease: { id: '123' } }));
      } else if (req.url === '/release') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ released: true }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const work = async () => {
      return 'work-result';
    };

    const result = await withLease('mybox', { who: 'test', task: 't', estSeconds: 10 }, work);
    assert.equal(result, 'work-result');
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('withLease calls release exactly once after work resolves -- assert by counting POST /release hits on the stub', async () => {
  saveEnv();
  let server;
  let releaseCount = 0;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ granted: true, lease: { id: '123' } }));
      } else if (req.url === '/release') {
        releaseCount++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ released: true }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const work = async () => {
      return 'work-result';
    };

    await withLease('mybox', { who: 'test', task: 't', estSeconds: 10 }, work);
    assert.equal(releaseCount, 1);
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('withLease still calls release exactly once when work throws, and rethrows the original error', async () => {
  saveEnv();
  let server;
  let releaseCount = 0;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ granted: true, lease: { id: '123' } }));
      } else if (req.url === '/release') {
        releaseCount++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ released: true }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const work = async () => {
      throw new Error('work-error');
    };

    let caughtError;
    try {
      await withLease('mybox', { who: 'test', task: 't', estSeconds: 10 }, work);
    } catch (e) {
      caughtError = e;
    }

    assert.equal(releaseCount, 1);
    assert.ok(caughtError);
    assert.equal(caughtError.message, 'work-error');
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('withLease STILL RUNS work when the claim is refused (409), and does not call release', async () => {
  saveEnv();
  let server;
  let releaseCount = 0;
  let workRan = false;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
          granted: false, 
          state: 'busy', 
          holder: 'someone', 
          etaSeconds: 42, 
          recommend: 'haiku' 
        }));
      } else if (req.url === '/release') {
        releaseCount++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ released: true }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const work = async () => {
      workRan = true;
      return 'work-result';
    };

    const result = await withLease('mybox', { who: 'test', task: 't', estSeconds: 10 }, work);
    assert.equal(workRan, true);
    assert.equal(result, 'work-result');
    assert.equal(releaseCount, 0);
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('withLease STILL RUNS work when the board is unreachable', async () => {
  saveEnv();
  let workRan = false;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:19878';
    
    const work = async () => {
      workRan = true;
      return 'work-result';
    };

    const result = await withLease('mybox', { who: 'test', task: 't', estSeconds: 10 }, work);
    assert.equal(workRan, true);
    assert.equal(result, 'work-result');
  } finally {
    restoreEnv();
  }
});

test('onNotice fires exactly once with a string on the refused path', async () => {
  saveEnv();
  let server;
  let noticeCount = 0;
  let noticeStr = '';
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
          granted: false, 
          state: 'busy', 
          holder: 'someone', 
          etaSeconds: 42, 
          recommend: 'haiku' 
        }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const work = async () => {
      return 'work-result';
    };

    const onNotice = (msg) => {
      noticeCount++;
      noticeStr = msg;
    };

    await withLease('mybox', { who: 'test', task: 't', estSeconds: 10, onNotice }, work);
    assert.equal(noticeCount, 1);
    assert.ok(typeof noticeStr === 'string');
    assert.ok(noticeStr.length > 0);
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('onNotice does NOT fire on the granted path', async () => {
  saveEnv();
  let server;
  let noticeCount = 0;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ granted: true, lease: { id: '123' } }));
      } else if (req.url === '/release') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ released: true }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const work = async () => {
      return 'work-result';
    };

    const onNotice = (msg) => {
      noticeCount++;
    };

    await withLease('mybox', { who: 'test', task: 't', estSeconds: 10, onNotice }, work);
    assert.equal(noticeCount, 0);
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});

test('an onNotice that throws does not prevent work from running or its value being returned', async () => {
  saveEnv();
  let server;
  let workRan = false;
  try {
    process.env.KITCHEN_BOARDS = 'mybox=http://localhost:0';
    
    const stubServer = await createStubServer(0, (req, res, body) => {
      if (req.url === '/claim') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
          granted: false, 
          state: 'busy', 
          holder: 'someone', 
          etaSeconds: 42, 
          recommend: 'haiku' 
        }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    process.env.KITCHEN_BOARDS = `mybox=http://localhost:${stubServer.address().port}`;
    
    const work = async () => {
      workRan = true;
      return 'work-result';
    };

    const onNotice = (msg) => {
      throw new Error('onNotice-error');
    };

    const result = await withLease('mybox', { who: 'test', task: 't', estSeconds: 10, onNotice }, work);
    assert.equal(workRan, true);
    assert.equal(result, 'work-result');
    
    await closeServer(stubServer);
  } catch (e) {
    if (server) await closeServer(server);
    throw e;
  } finally {
    restoreEnv();
  }
});
