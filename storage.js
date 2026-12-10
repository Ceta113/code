// 방 저장소: 서버가 다시 켜져도 세계가 남도록 방 상태를 저장한다.
// - UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN 이 있으면 Upstash Redis(무료)에 저장 (Render 무료 플랜용)
// - 없으면 DATA_DIR(기본 ./data) 폴더에 파일로 저장 (내 컴퓨터, 디스크가 있는 서버용)
// 저장 내용은 gzip으로 압축한다. 열쇠는 방 코드의 해시라서 방 코드 자체는 저장되지 않는다.
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

const pack = (obj) => zlib.gzipSync(Buffer.from(JSON.stringify(obj)));
const unpack = (buf) => JSON.parse(zlib.gunzipSync(buf).toString("utf8"));

function upstash(url, token) {
  const call = async (cmd) => {
    const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
    if (!res.ok) throw new Error(`Upstash ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()).result;
  };
  return {
    kind: "upstash",
    async save(key, obj) {
      await call(["SET", `room:${key}`, pack(obj).toString("base64")]);
    },
    async load(key) {
      const v = await call(["GET", `room:${key}`]);
      return v ? unpack(Buffer.from(v, "base64")) : null;
    },
  };
}

function files(dir) {
  const file = (key) => path.join(dir, `${key}.json.gz`);
  return {
    kind: "file",
    dir,
    async save(key, obj) {
      await fs.mkdir(dir, { recursive: true });
      const tmp = file(key) + ".tmp";
      await fs.writeFile(tmp, pack(obj));
      await fs.rename(tmp, file(key)); // 쓰다 끊겨도 이전 저장본이 남도록
    },
    async load(key) {
      try {
        return unpack(await fs.readFile(file(key)));
      } catch (err) {
        if (err.code === "ENOENT") return null;
        throw err;
      }
    },
  };
}

export function createStorage(env = process.env) {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) return upstash(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN);
  if (env.DATA_DIR === "off") return null;
  return files(env.DATA_DIR || path.resolve("data"));
}
