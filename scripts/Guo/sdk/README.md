# 红果本地 SDK

以下四个文件逐字节取自 [openhongguo 0.4.1 的 npm 发布包](https://registry.npmjs.org/openhongguo/-/openhongguo-0.4.1.tgz)，保留 Apache-2.0 和 Go BSD 授权。上游见 [beilunyang/openhongguo](https://github.com/beilunyang/openhongguo/tree/v0.4.1/bindings/node)。用于个人学习和研究。

| 原包路径 | SHA-256 |
| --- | --- |
| `dist/openhongguo.wasm` | `f99ac1d4e00b9c81d1c139b84c1aff9e7e4b15d3e558feafb9fdcdc91e9d41d2` |
| `dist/wasm_exec.js` | `45ce9dfe7211247544ab6f4268eb8cb5b6f3d5ae602dc3b51447b7eada99c229` |
| `GO_LICENSE` | `911f8f5782931320f5b8d1160a76365b83aea6447ee6c04fa6d5591467db9dad` |
| `LICENSE` | `c95bae1d1ce0235ecccd3560b772ec1efb97f348a79f0fbe0a634f0c2ccefe2c` |

在空目录运行 `npm pack --ignore-scripts openhongguo@0.4.1`，用 `tar -xf openhongguo-0.4.1.tgz` 解包，按表格从 `package/` 中复制上述四个文件到此目录。整个 tgz 的 npm integrity 为 `sha512-zJAaDd7OpBJ51UvkUYui0KQw2jYma6YcVpGPRB6mbkH3gfAM+cgNmyu/slf7NvW7bwzk6oLLoLXShsKrQjCRnA==`。

`../sdk.ts` 在本机临时 WebView 内运行 WebAssembly。WebView 不加载外部页面，网络调用经 Scripting 检查域名和路径后直连红果。匿名设备档案保存于脚本 Keychain。播放地址和媒体密钥只用于本次播放，不写入该档案。无需运行 Node 服务。

在仓库根目录执行 `node --test scripts/Guo/tests/media*.cjs` 运行离线检查。设置 `GUO_FFMPEG=1` 增加合成音视频解码校验。联网抽查另设 `GUO_MEDIA_LIVE=1`，会向红果请求公开剧集并读取分集开头。
