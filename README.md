# 自行车过水溅水模拟

静态的三维交互页面：自行车骑过水泊时，轮胎带起的水飞到哪里、落在骑行者身上多少。

## 打开

页面用了 ES 模块，要通过 HTTP 访问，不能直接双击 `index.html`：

    cd /root/repos/bike-splash
    python3 -m http.server 8080

然后浏览器打开 `http://<这台机器>:8080/`。部署时把整个目录当静态文件放上去即可，不需要构建。

## 测试

    npm test

物理内核（`js/physics/`）不依赖浏览器，测试在 node 里跑：抛体解析解、雨滴终端速度、
步长收敛、水量守恒、可重复性、挡泥板和后车的趋势。

## 目录

    index.html, css/        页面
    js/physics/             模拟内核（公式、几何、粒子与碰撞、车速扫描）
    js/render/world3d.js    三维场景
    js/ui/                  参数面板、读数、图表
    js/main.js              组装
    vendor/                 three.js r188（MIT），已打包成单文件
    tests/                  node 测试
    docs/plan.md            功能范围、物理模型、依据与局限

## 可信程度

趋势和相对比较可以信；毫升数是量级估计。哪些是物理公式、哪些是校准系数、哪些是经验近似，
见 `docs/plan.md` 第三节，页面的"说明"页有简版。
