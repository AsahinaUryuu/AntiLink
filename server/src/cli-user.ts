import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { AuthService } from './auth.js';
import { loadConfig } from './config.js';

async function main() {
  const config = loadConfig();
  const auth = new AuthService(config.dataDir, config.jwtSecret);
  const cmd = process.argv[2] || 'interactive';

  if (cmd === 'gen-secret') {
    console.log(crypto.randomBytes(32).toString('hex'));
    return;
  }

  if (cmd === 'create') {
    const [, , , username, password, displayName] = process.argv;
    if (!username || !password) {
      console.error('Usage: npm run setup -- create <username> <password> [displayName]');
      process.exit(1);
    }
    const user = auth.createUser(username, password, displayName);
    console.log(`✅ 管理员账号已创建: ${user.username} (${user.displayName})`);
    return;
  }

  if (cmd === 'reset-password') {
    const [, , , username, newPassword] = process.argv;
    if (!username || !newPassword) {
      console.error('Usage: npm run setup -- reset-password <username> <newPassword>');
      process.exit(1);
    }
    auth.resetPassword(username, newPassword);
    console.log(`✅ 账号 ${username} 密码已重置，所有旧设备登录会话已强制下线。`);
    return;
  }

  const rl = readline.createInterface({ input, output });
  try {
    console.log('\n=== AntiLink 账号与安全初始化向导 ===');
    const action = auth.hasUsers()
      ? (await rl.question('检测到已有账号，请输入操作 [1=新增账号 / 2=重置密码 / 3=生成VPS隧道密钥]: ')).trim()
      : '1';

    if (action === '3') {
      console.log('\n推荐 VPS TUNNEL_SECRET (64位随机十六进制):');
      console.log(crypto.randomBytes(32).toString('hex'));
      return;
    }

    const username = (await rl.question('请输入用户名 (3~32位英文/数字，例如 admin): ')).trim();
    const password = (await rl.question('请输入强密码 (至少8位): ')).trim();

    if (action === '2') {
      auth.resetPassword(username, password);
      console.log(`✅ 密码已重置成功！`);
    } else {
      const displayName = (await rl.question('请输入界面显示昵称 (直接回车默认与用户名一致): ')).trim() || username;
      const user = auth.createUser(username, password, displayName);
      console.log(`✅ 管理员账号创建成功：${user.username} (${user.displayName})`);
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('❌ 操作失败:', (err as Error).message);
  process.exit(1);
});
