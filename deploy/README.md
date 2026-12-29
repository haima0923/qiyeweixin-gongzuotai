# 部署到 bjxt.barsan.cn

目标服务器为 `47.101.190.76`。此配置适用于使用 systemd 的 Linux 服务器，复用服务器现有的 Nginx 和 TLS 管理方式。

## 客服试用

已部署的应用请先阅读[客服升级与验证](../docs/客服部署与验证.md)。请在独立目录安装新依赖和测试，保留线上专用的 Node 运行时、短信及企微配置，完成备份与副本演练再切换。不要使用演示数据库覆盖正式库。

## 安装应用

在云控制台的远程终端确认运行环境和权限。通过 Workbench 文件管理将部署包上传至当前用户可读的目录。服务器安装的 Node.js 须为 24 或更新版本，并位于 systemd 服务可访问的系统路径。

```sh
node --version
sudo install -d -m 0755 /opt/barsan-quote /var/www/barsan-quote
sudo tar --no-same-owner -xzf barsan-quote-deploy.tar.gz -C /opt/barsan-quote
sudo npm ci --omit=dev --prefix /opt/barsan-quote
sudo install -d -m 0750 /etc/barsan-quote
sudo test -e /etc/barsan-quote/app.env || sudo install -m 0600 /opt/barsan-quote/.env.example /etc/barsan-quote/app.env
sudoedit /etc/barsan-quote/app.env
```

在 `app.env` 中设置以下值，并按项目说明填写企微和短信配置。正式数据库单独存放，部署包内只有程序和配置模板。

| 变量 | 值 |
| --- | --- |
| `APP_URL` | `https://bjxt.barsan.cn` |
| `HOST` | `127.0.0.1` |
| `PORT` | `4317` |
| `DB_PATH` | `/var/lib/barsan-quote/production.sqlite` |
| `APP_KEY` | 至少 32 个字符的随机密钥 |
| `CLIENT_IP_HEADER` | `X-Real-IP` |

确认服务器的 `4317` 端口可用后，启动应用并检查本机上游。

```sh
sudo install -m 0644 /opt/barsan-quote/deploy/barsan-quote.service /etc/systemd/system/barsan-quote.service
sudo systemctl daemon-reload
sudo systemctl enable --now barsan-quote
sudo systemctl is-active barsan-quote
curl --fail --silent --show-error http://127.0.0.1:4317/api/session
```

## 配置 Nginx 和证书

正式站点使用 `nginx/bjxt.barsan.cn.conf`，其中引用了 `nginx/barsan-quote.locations.conf`。HTTP 校验路径使用 `/var/www/barsan-quote` 作为网站根目录。安装证书到 `/etc/nginx/ssl/bjxt.barsan.cn.fullchain.pem` 和 `/etc/nginx/ssl/bjxt.barsan.cn.key` 后启用该配置。企微的域名校验文件按原文件名放到 `/var/www/barsan-quote/`，同时可从 HTTP 和 HTTPS 校验。

校验通过后，用当前 Nginx 的管理方式重新加载该站点。

```sh
sudo nginx -t
sudo systemctl reload nginx
curl --fail --silent --show-error --head https://bjxt.barsan.cn/
curl --fail --silent --show-error --head https://bjxt.barsan.cn/customer
```

若 Nginx 由面板或容器托管，使用对应的配置检查和重载入口。外网 HTTPS 验证通过后，在企微后台完成可信域名、应用主页和可信 IP 配置，再从工作台验证登录、询价和报价通知。

## 迪拜测试环境

测试域名为 `bj.barsan.com.cn`。服务器 `8.209.58.190` 使用 `barsan-quote-test.service` 和 `nginx/bj.barsan.com.cn.test.conf`。Nginx 在 HTTPS 入口校验测试账号后转发至本机。测试账号的密码哈希保存在 `/etc/barsan-quote-test/test.htpasswd`，账号明文由部署者单独交付。

测试模式使用 `/var/lib/barsan-quote-test/demo.sqlite`，可切换模拟员工身份并使用模拟客户验证码。正式企微账号、短信和真实业务数据应在正式环境使用。
