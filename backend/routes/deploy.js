// 드론 deb 설치 — 받은 .deb 를 ssh 로 보드 /tmp 에 올리고 sudo dpkg -i, 출력은 잡 로그로.
import express, { Router } from 'express';
import { Client } from 'ssh2';
import { logJob, jobView } from '../jobs.js';

const MAX_DEB = '2gb';
const SSH_PORT = 22;
const SSH_TIMEOUT_MS = 10000;

const router = Router();

router.post('/api/deploy-deb', express.raw({ type: 'application/octet-stream', limit: MAX_DEB }), (req, res) => {
  const host = String(req.get('x-host') || '').trim();
  const user = decodeURIComponent(req.get('x-user') || '');
  const pass = decodeURIComponent(req.get('x-pass') || '');
  const name = decodeURIComponent(req.get('x-name') || 'package.deb');
  const is_invalid = !host || !user || !Buffer.isBuffer(req.body) || req.body.length === 0;
  if (is_invalid) {
    res.status(400).json({ error: '호스트·계정·deb 파일이 필요합니다' });
    return;
  }
  const remote = `/tmp/rdash-${Date.now()}.deb`;
  const rec = logJob(`deb 설치 ${name} → ${user}@${host}`);
  const fail = (msg) => {
    rec.push(msg);
    rec.status = 'error';
  };
  const conn = new Client();
  conn.on('error', (e) => fail(`접속 실패: ${e.message}`));
  conn.on('ready', () => {
    rec.push(`접속됨 — ${(req.body.length / 1048576).toFixed(1)} MB 올리는 중`);
    conn.sftp((err, sftp) => {
      if (err) {
        fail(`sftp 실패: ${err.message}`);
        conn.end();
        return;
      }
      sftp.writeFile(remote, req.body, (werr) => {
        if (werr) {
          fail(`업로드 실패: ${werr.message}`);
          conn.end();
          return;
        }
        rec.push('업로드 완료 — dpkg -i 실행');
        conn.exec(`sudo -S -p '' dpkg -i ${remote}; rc=$?; rm -f ${remote}; exit $rc`, (eerr, stream) => {
          if (eerr) {
            fail(`실행 실패: ${eerr.message}`);
            conn.end();
            return;
          }
          stream.on('data', (d) => rec.push(d.toString()));
          stream.stderr.on('data', (d) => rec.push(d.toString()));
          stream.on('close', (code) => {
            rec.push(`종료 코드 ${code}`);
            rec.status = code ? 'error' : 'done';
            conn.end();
          });
          stream.end(pass + '\n');
        });
      });
    });
  });
  conn.connect({ host, port: SSH_PORT, username: user, password: pass, readyTimeout: SSH_TIMEOUT_MS });
  res.json(jobView(rec));
});

export default router;
