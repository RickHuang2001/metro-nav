# 地铁车厢导航（上海）

选好**出发站出入口**和**目的站出口**，算出：走哪个楼梯/电梯、在哪节车厢（哪扇屏蔽门）等车，
下车后怎样走最快到换乘站台或出口；并给出站内 3D 路线。手机浏览器直接打开即可（PWA，可离线缓存已看过的站）。

## 目录

```
app/                  静态网页（index.html, src/, data/, vendor/three.module.min.js）
  data/network.json       线网：线路、车站、站间运行时间、官方方向名
  data/station_index.json 各站换乘/出入口步行时间摘要（粗路由用）
  data/stations/<站名>.json  已建模车站的导航包（节点、步行时间矩阵、网格、3D 轮廓）
scripts/
  crawl_official.py       抓取官方 API：线路、车站、出入口、电梯、站层图
  fetch_plantrip.py       官方路径查询 → 相邻站与区间运行时间
  fetch_fltime.py         官方首末班/方向名
  build_network.py        → app/data/network.json
  compile_station.py      模型 + 分割 → app/data/stations/<站名>.json
  build_station_index.py  → app/data/station_index.json
  serve.py                本地静态服务器（局域网）
tools/                    站层图预处理、分割、校验、叠加图、放大裁切
data/
  raw/                    官方 API 原始数据
  img/                    官方站层图（530 张）
  models/<SID>.json       数字化后的车站模型（人工/代理录入）
docs/DIGITIZE.md          数字化说明
tests/route.test.mjs      路由冒烟测试
```

## 运行

```bash
python3 scripts/serve.py 8765          # 然后打开 http://<本机局域网IP>:8765/
node tests/route.test.mjs              # 路由测试
```

重新构建数据：

```bash
python3 scripts/crawl_official.py      # 首次或更新官方数据
.venv/Scripts/python.exe tools/segment_all.py        # 预处理 + 分割全部站层图
.venv/Scripts/python.exe scripts/build_network.py
.venv/Scripts/python.exe scripts/compile_station.py --all
.venv/Scripts/python.exe scripts/build_station_index.py
```

## 数据来源与算法

- **线网/运行时间**：上海地铁官网路径查询接口（`m.shmetro.com/interface/plantrip`）的区间时间，按查询取均值。
- **出入口/无障碍电梯**：官网车站信息接口（`stationInfo`）。电梯说明里的"往XX方向NN号门"用来校准车门位置。
- **站内结构**：官网站层图（`service.shmetro.com/skin/zct/<SID>.jpg`）。图像分割得到可走行地面、轨道、楼层；
  出入口、楼梯/电梯、轨道方向由数字化模型给出（`docs/DIGITIZE.md`）。
- **车门位置**：按各线编组（A 型 8/6 节 5 门、C 型 6/4/7 节 4 门、16 号线 3 门等）把列车居中放在站台轨道上，
  车门间距按车型；每条轨道按自己的比例（列车长 = 轨道条带长）。
- **路由**：先在站间图上做 Dijkstra（换乘代价用各站预计算的站台间步行时间），
  再在选定路线上做"车门级"动态规划：同一趟车的同一扇门在两端对应。目标是
  `换乘步行 + 20 × 出站步行 + 0.02 × 进站步行`：最后一趟车的车门取离目的站出口最近的，
  前面各趟车的车门取让换乘时间最短的，进站步行几乎不计（等车时间可以利用）。
  进站和出站必须经过闸机（图上画了安检时先过安检），换乘在付费区内。
- **站内步行**：每层 0.5 m 网格最短路；楼梯/扶梯/电梯按高度计固定时间；带行李/无障碍模式下楼梯加罚 150 秒。

## 已知限制

- 车厢位置按列车居中停靠推算；个别线路（8 号线 6/7 节混跑、16 号线 3/6 节、机场联络线 4/8 节）实际停靠位置可能不同。
- 屏蔽门编号按"1 号门在车头"推算（上海火车站 1 号线电梯锚点支持这一假设），以现场为准。
- 未建模的车站按估算时间给出路线，不提供车厢建议。

## 发布

- 线上地址：https://rickhuang2001.github.io/metro-nav/ （GitHub Pages，发布 `gh-pages` 分支，内容就是 `app/`）
- 项目代码在 `main` 分支；`gh-pages` 只放静态网页，由 `python3 scripts/publish.py "说明"` 生成并推送，Pages 随即重新发布。
- 仓库里不含官方站层图（`data/img/`）和预处理产物（`work/`），需要时按上面"重新构建数据"的步骤重新生成。
- 本地局域网：`python3 scripts/serve.py 8765`。
