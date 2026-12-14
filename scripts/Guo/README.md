# 红果鉴 2.1.1

[在 Scripting 中安装](https://scripting.fun/import_scripts?urls=%5B%22https%3A%2F%2Fraw.githubusercontent.com%2Fwuyunkang%2Fscripting-scripts%2Fmain%2FGuo.zip%22%5D) · [下载 Guo.scripting](https://raw.githubusercontent.com/wuyunkang/scripting-scripts/main/Guo.scripting) · [下载 ZIP](https://raw.githubusercontent.com/wuyunkang/scripting-scripts/main/Guo.zip)

用已安装 Scripting 的设备打开安装链接，选择「在 Scripting 中打开」并导入。已有 Guo 时选择更新，保留脚本名和 `guo.v1.library` 中的追剧、历史与播放偏好。使用支持 WebViewController、WebAssembly、AVPlayer、HttpServer 和 FFmpeg 的新版 Scripting。运行不依赖电脑或自建服务。

## 使用

| 入口 | 操作 |
| --- | --- |
| 发现 | 双栏首页可聚焦真人剧或漫剧。切到推荐、AI 剧或追剧，按榜单、演员、分类或 15 天上新日历找剧。 |
| 搜索 | 查看热搜、联想和分类型结果，或粘贴含红果官网详情页、分集链接的分享文本。 |
| 刷剧 | 上下滑动，在底部选择换剧或换集。点剧集进入详情，可切季、分组选集、跳至指定集、查看原著和其他改编。番茄原著在官方网页打开。 |
| 播放 | 可切换倍速、清晰度、线路和画中画。点双箭头全屏，可选择完整画面或填满屏幕。清屏保留弹幕开关状态，轻点画面恢复控制。每集单独记住进度，普通播放可自动衔接下一季，刷剧时由你选季。 |
| 互动 | 查看剧评、单集评论与楼中楼回复。点击弹幕可定位到对应时间，登录后可发送弹幕。 |
| 追剧 | 列表和海报视图均会合并多季。可按剧名、更新、完播或上线状态筛选。右上角刷新按钮检查追剧更新。脚本运行时每 15 分钟轮换检查一批，点开新季或已更新剧集可清除提示。 |
| 预约 | 启动和回到前台时检查预约上线，自动检查最短间隔五分钟。系统允许通知时可收到上线提醒。 |
| 设置 | 可选登录、同步、调整播放偏好和外接键盘快捷键、管理下载或检查播放器。 |

在开放下载的剧集中，长按任意集号下载该集，或从选集菜单下载当前集、本季或所有已上线且可下载的季。文件保存在 Scripting 文稿的 `红果/<剧名>-<剧集编号>/第001集.mp4`。下载管理支持暂停、重试、按批取消、预览、分享和删除。退出脚本会暂停未完成任务。能在线播放的剧集也可能不开放下载。

默认外接键盘快捷键为 ↑/↓ 或 W/S 切换，N 换剧，C 追剧，X 评论，E 选集，Shift+E 下一季，V 下载，J 清屏，B 弹幕。打开选集后用方向键定位，回车播放，Esc 返回。

## 账号与网络

在「设置 → 登录红果」打开官方扫码或验证码登录页。小屏设备可以双指放大登录窗口。

- 公开内容可匿名浏览。登录通过红果官网完成，凭据由本机钥匙串保存。拉取云端记录会合并到本地。双向同步默认关闭，开启后才会自动提交新增追剧、预约变更和播放进度。单条进度上传和发送弹幕由用户主动操作。清空本机历史不会删除云端记录。
- 站源优先使用红果接口。普通取流故障依次尝试原有 App、官网及旧版备用接口 `djapi.999888456.xyz`。调用备用接口时会发送剧集、分集编号和播放参数，不附带红果登录凭据。SDK 明确要求登录、验证或官方授权时停止。
- 加密媒体优先通过设备本机回环地址分段处理，失败后尝试缓冲和 FFmpeg 封装。临时文件在释放播放器时清理。后台连播和画中画受设备、系统与 Scripting 运行状态影响。

## 检查与开发

通过「设置 → 检查播放器」选择本地解码或在线播放。在线播放检查通过匿名红果接口请求一集，静音播放至少一秒，清理临时资源，不写入历史。也可在 Scripting 中使用以下入口。

```text
scripting://run/Guo?verifyLive=1
scripting://run/Guo?verifyMedia=1
scripting://run/Guo?binge=1
```

开发机使用 Node.js 22。仓库根目录下执行以下命令，联网测试还需 PATH 中有 FFmpeg。

```sh
cd tools/guo
npm ci
npm test
npm run live
npm run build
```

`npm test` 执行类型检查、离线测试和安装包校验。`npm run live` 另测公开目录、榜单、分类、上新、搜索、详情、评论、弹幕与真实媒体首块音画解码。账号写入、获准下载和系统播放器使用模拟测试，需在有条件的设备上另行验收。`npm run build` 在仓库根目录生成内容相同的 `Guo.zip` 和 `Guo.scripting`，包内不包含开发依赖或本机数据。

## 来源

在本仓库 [Guo 1.1](https://github.com/wuyunkang/scripting-scripts/tree/c4e8fec8ab36020e4f9ee140be586fff4ff665d6/scripts/Guo) 上，将 [MyDouyin 红果模式](https://github.com/margbug01/MyDouyin/blob/23cc431ab9755c0df04b481892659eb483e01ddc/guides/hongguo.md) 的交互、目录、账号、播放和媒体处理适配为 Scripting 原生 TSX。保留原有 [guoapp 取流实现参考](https://github.com/Xanerix/guoapp/blob/main/native/core/provider_hongguo_player_sign.go)。随包附 [Apache 2.0](LICENSE)、[上游声明](NOTICE) 及 [openhongguo 0.4.1 的来源、校验值与授权](sdk/README.md)。
