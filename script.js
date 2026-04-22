// 状态对象
const state = {
  rawRows: [],
  columns: [],
  targetCol: "",
  transforms: {},
  result: null,
  chart: null,
  yTransform: "none"
};

// 元素对象（仅在浏览器环境中使用）
let els = {};
if (typeof window !== 'undefined') {
  els = {
    csvFile: document.querySelector("#csvFile"),
    fileInfo: document.querySelector("#fileInfo"),
    targetCol: document.querySelector("#targetCol"),
    transformArea: document.querySelector("#transformArea"),
    autoOptimizeBtn: document.querySelector("#autoOptimizeBtn"),
    optimizeResult: document.querySelector("#optimizeResult"),
    runBtn: document.querySelector("#runBtn"),
    plotXCol: document.querySelector("#plotXCol"),
    metrics: document.querySelector("#metrics"),
    equation: document.querySelector("#equation"),
    coefTableWrap: document.querySelector("#coefTableWrap"),
    exportBtn: document.querySelector("#exportBtn"),
    dataTable: document.querySelector("#dataTable"),
    apiUrl: document.querySelector("#apiUrl"),
    exportFolder: document.querySelector("#exportFolder"),
    browseFolder: document.querySelector("#browseFolder"),
    startApi: document.querySelector("#startApi"),
    stopApi: document.querySelector("#stopApi"),
    apiStatus: document.querySelector("#apiStatus"),
    csvPreview: document.querySelector("#csvPreview")
  };
}

// API服务器状态
let apiServer = null;
let apiProcess = null;

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((s) => s.trim().length > 0);
  if (lines.length < 2) throw new Error("CSV 至少包含表头和 1 行数据");
  const headers = lines[0].split(",").map((h) => h.trim());
  const rows = lines.slice(1).map((line) => line.split(",").map((v) => v.trim()));
  const parsed = rows.map((r) => {
    const obj = {};
    headers.forEach((h, i) => {
      const n = Number(r[i]);
      obj[h] = Number.isFinite(n) ? n : NaN;
    });
    return obj;
  });
  return { headers, rows: parsed };
}

function applyTransform(x, type) {
  if (type === "log") return x > 0 ? Math.log(x) : NaN; // 自然对数（以e为底）
  if (type === "square") return x ** 2;
  if (type === "sqrt") return x >= 0 ? Math.sqrt(x) : NaN;
  if (type === "zero") return 0; // 清零变换，去除变量影响
  return x;
}

function safeFixed(v, n = 6) {
  return Number.isFinite(v) ? v.toFixed(n) : "NaN";
}

function sigStars(p) {
  if (!Number.isFinite(p)) return "";
  if (p < 0.001) return "***";
  if (p < 0.01) return "**";
  if (p < 0.05) return "*";
  return "";
}

function sigLabel(p) {
  const stars = sigStars(p);
  if (!stars) return "不显著 (p≥0.05)";
  return `显著 ${stars}`;
}

// 数值稳定度在中小数据集足够，满足教学模拟用途
function gammaln(z) {
  const c = [
    76.18009172947146,
    -86.50532032941677,
    24.01409824083091,
    -1.231739572450155,
    0.001208650973866179,
    -0.000005395239384953
  ];
  let x = z;
  let y = z;
  let t = x + 5.5;
  t -= (x + 0.5) * Math.log(t);
  let s = 1.000000000190015;
  for (let i = 0; i < c.length; i += 1) {
    y += 1;
    s += c[i] / y;
  }
  return -t + Math.log(2.5066282746310005 * s / x);
}

function betacf(a, b, x) {
  const maxIter = 200;
  const eps = 3e-7;
  const fpmin = 1e-30;
  let qab = a + b;
  let qap = a + 1;
  let qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpmin) d = fpmin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIter; m += 1) {
    let m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

function betai(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(gammaln(a + b) - gammaln(a) - gammaln(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

function studentTCdf(t, df) {
  const x = df / (df + t * t);
  const ib = betai(df / 2, 0.5, x);
  if (t >= 0) return 1 - 0.5 * ib;
  return 0.5 * ib;
}

function fCdf(f, d1, d2) {
  const x = (d1 * f) / (d1 * f + d2);
  return betai(d1 / 2, d2 / 2, x);
}

// 保存因变量的变换类型
state.yTransform = "none";

function buildTransformed() {
  const yCol = state.targetCol;
  let xCols = state.columns.filter((c) => c !== yCol);
  
  // 检测并移除常数变量
  const nonConstantCols = [];
  for (const col of xCols) {
    const values = state.rawRows.map(row => row[col]);
    const uniqueValues = new Set(values);
    if (uniqueValues.size > 1) {
      nonConstantCols.push(col);
    }
  }
  
  // 如果所有自变量都是常数，使用第一个自变量
  if (nonConstantCols.length === 0 && xCols.length > 0) {
    nonConstantCols.push(xCols[0]);
  }
  
  xCols = nonConstantCols;
  
  const rows = [];
  state.rawRows.forEach((row) => {
    let y = row[yCol];
    y = applyTransform(y, state.yTransform);
    if (!Number.isFinite(y)) return;
    const x = [];
    for (const col of xCols) {
      const type = state.transforms[col] || "none";
      const v = applyTransform(row[col], type);
      if (!Number.isFinite(v)) return;
      x.push(v);
    }
    rows.push({ y, x, origin: row });
  });
  return { rows, xCols };
}

function runRegression() {
  const { rows, xCols } = buildTransformed();
  const n = rows.length;
  const p = xCols.length;
  if (n <= p + 1) throw new Error("有效样本不足，请减少变量或检查数据。");

  const X = rows.map((r) => [1, ...r.x]);
  const y = rows.map((r) => [r.y]);
  const Xt = math.transpose(X);
  const XtX = math.multiply(Xt, X);
  const XtXInv = math.inv(XtX);
  const beta = math.multiply(math.multiply(XtXInv, Xt), y);
  const yHat = math.multiply(X, beta).valueOf().map((v) => v[0]);
  const yArr = y.map((v) => v[0]);
  const yMean = math.mean(yArr);

  let sse = 0;
  let sst = 0;
  for (let i = 0; i < n; i += 1) {
    sse += (yArr[i] - yHat[i]) ** 2;
    sst += (yArr[i] - yMean) ** 2;
  }
  const ssr = sst - sse;
  const r2 = sst === 0 ? 1 : 1 - sse / sst;
  const adjR2 = 1 - ((1 - r2) * (n - 1)) / (n - p - 1);

  const dfModel = p;
  const dfError = n - p - 1;
  const msr = ssr / dfModel;
  const mse = sse / dfError;
  const fStat = msr / mse;
  const pF = 1 - fCdf(fStat, dfModel, dfError);

  const covBeta = math.multiply(mse, XtXInv).valueOf();
  const coef = beta.valueOf().map((v) => v[0]);
  const coefStats = coef.map((b, i) => {
    const se = Math.sqrt(covBeta[i][i]);
    const t = b / se;
    const pVal = 2 * (1 - studentTCdf(Math.abs(t), dfError));
    return { b, se, t, pVal };
  });

  state.result = {
    n,
    p,
    xCols,
    coefStats,
    r2,
    adjR2,
    fStat,
    pF,
    yArr,
    yHat,
    rows
  };
}

function renderMetrics() {
  // 仅在浏览器环境中渲染
  if (typeof window === 'undefined') return;
  
  const r = state.result;
  const modelSigClass = r.pF < 0.05 ? "metric-significant" : "metric-nonsignificant";
  const modelTagClass = r.pF < 0.05 ? "sig-yes" : "sig-no";
  els.metrics.innerHTML = `
    <div class="metric"><strong>样本数</strong><br>${r.n}</div>
    <div class="metric"><strong>R²</strong><br>${safeFixed(r.r2, 4)}</div>
    <div class="metric"><strong>调整 R²</strong><br>${safeFixed(r.adjR2, 4)}</div>
    <div class="metric"><strong>F 统计量</strong><br>${safeFixed(r.fStat, 4)}</div>
    <div class="metric ${modelSigClass}">
      <strong>F 的 p 值</strong><br>${safeFixed(r.pF, 6)}<br>
      <span class="sig-tag ${modelTagClass}">${sigLabel(r.pF)}</span>
    </div>
  `;
}

function renderEquation() {
  // 仅在浏览器环境中渲染
  if (typeof window === 'undefined') return;
  
  const r = state.result;
  const names = ["Intercept", ...r.xCols];
  
  // 生成带有变换信息的变量名
  const getVariableName = (name, index) => {
    if (index === 0) return "截距";
    const colName = r.xCols[index - 1];
    const transform = state.transforms[colName] || "none";
    switch (transform) {
      case "log": return `ln(${colName})`;
      case "square": return `${colName}²`;
      case "sqrt": return `√${colName}`;
      case "zero": return `0`;
      default: return colName;
    }
  };
  
  // 生成方程项，处理符号，不显示星号
  const terms = [];
  r.coefStats.forEach((c, i) => {
    const coef = safeFixed(c.b, 4);
    const varName = getVariableName(names[i], i);
    
    // 处理第一个项（截距）
    if (i === 0) {
      terms.push(`${coef}`);
    } else {
      // 处理符号
      const sign = coef.startsWith('-') ? '' : '+';
      const absCoef = coef.startsWith('-') ? coef : '+' + coef;
      terms.push(`${absCoef}×${varName}`);
    }
  });
  
  // 生成带有变换信息的因变量名称
  const getTransformedYName = (colName, transform) => {
    switch (transform) {
      case "log": return `ln(${colName})`;
      case "square": return `${colName}²`;
      case "sqrt": return `√${colName}`;
      default: return colName;
    }
  };
  
  // 生成方程字符串，添加换行，使用变换后的因变量名称
  const transformedYName = getTransformedYName(state.targetCol, state.yTransform);
  let equation = `${transformedYName} = ${terms[0]}`;
  for (let i = 1; i < terms.length; i++) {
    equation += `\n  ${terms[i]}`;
  }
  
  // 生成系数统计表
  const statsLines = [
    "变量,系数,标准误,t值,p值"
  ];
  r.coefStats.forEach((c, i) => {
    const varName = getVariableName(names[i], i);
    statsLines.push(`${varName},${safeFixed(c.b)},${safeFixed(c.se)},${safeFixed(c.t)},${safeFixed(c.pVal)}`);
  });
  
  const lines = [
    `回归方程：`,
    equation,
    ``,
    `系数统计：`,
    ...statsLines
  ];
  
  els.equation.textContent = lines.join("\n");
}

function renderCoefTable() {
  // 仅在浏览器环境中渲染
  if (typeof window === 'undefined') return;
  
  const r = state.result;
  const names = ["Intercept", ...r.xCols];
  const rows = r.coefStats
    .map((c, i) => {
      const isSig = c.pVal < 0.05;
      return `<tr class="${isSig ? "coef-sig" : "coef-nosig"}">
        <td>${names[i]}</td>
        <td>${safeFixed(c.b)}</td>
        <td>${safeFixed(c.se)}</td>
        <td>${safeFixed(c.t)}</td>
        <td>${safeFixed(c.pVal)}</td>
        <td>${sigLabel(c.pVal)}</td>
      </tr>`;
    })
    .join("");
  els.coefTableWrap.innerHTML = `
    <table>
      <tr>
        <th>变量</th><th>系数</th><th>标准误</th><th>t 值</th><th>p 值</th><th>显著性</th>
      </tr>
      ${rows}
    </table>
  `;
}

function renderTable() {
  // 仅在浏览器环境中渲染
  if (typeof window === 'undefined') return;
  
  if (!state.columns.length) {
    els.dataTable.innerHTML = "";
    return;
  }
  const head = `<tr>${state.columns.map((h) => `<th>${h}</th>`).join("")}</tr>`;
  const body = state.rawRows
    .slice(0, 200)
    .map((row) => `<tr>${state.columns.map((c) => `<td>${row[c]}</td>`).join("")}</tr>`)
    .join("");
  els.dataTable.innerHTML = `${head}${body}`;
}

function renderTransformSelectors() {
  // 仅在浏览器环境中渲染
  if (typeof window === 'undefined') return;
  
  const xCols = state.columns.filter((c) => c !== state.targetCol);
  
  // 构建完整的HTML内容
  let html = `
    <div class="transform-header">
      <h3>变量变换设置</h3>
      <p>当前因变量：<strong>${state.targetCol}</strong></p>
    </div>
    <div class="transform-section">
      <h4>因变量变换</h4>
      <div class="transform-item">
        <label>${state.targetCol}</label>
        <select id="yTransformSelect">
          <option value="none">不变换</option>
          <option value="log">自然对数(ln)</option>
          <option value="square">平方</option>
          <option value="sqrt">根号</option>
        </select>
      </div>
    </div>
    <div class="transform-section">
      <h4>自变量变换</h4>
      <div class="transform-grid">
  `;
  
  // 添加自变量变换选择器
  xCols.forEach((col) => {
    const transform = state.transforms[col] || "none";
    html += `
      <div class="transform-item">
        <label>${col}</label>
        <select class="xTransformSelect" data-col="${col}">
          <option value="none" ${transform === "none" ? "selected" : ""}>不变换</option>
          <option value="log" ${transform === "log" ? "selected" : ""}>自然对数(ln)</option>
          <option value="square" ${transform === "square" ? "selected" : ""}>平方</option>
          <option value="sqrt" ${transform === "sqrt" ? "selected" : ""}>根号</option>
          <option value="zero" ${transform === "zero" ? "selected" : ""}>清零</option>
        </select>
      </div>
    `;
  });
  
  html += `
      </div>
    </div>
  `;
  
  // 设置完整的HTML内容
  els.transformArea.innerHTML = html;
  
  // 设置因变量变换选择器的值并添加事件监听
  const yTransformSelect = document.querySelector("#yTransformSelect");
  if (yTransformSelect) {
    yTransformSelect.value = state.yTransform || "none";
    yTransformSelect.addEventListener("change", () => {
      state.yTransform = yTransformSelect.value;
    });
  }
  
  // 添加自变量变换选择器的事件监听
  document.querySelectorAll(".xTransformSelect").forEach((sel) => {
    const col = sel.dataset.col;
    sel.addEventListener("change", () => {
      state.transforms[col] = sel.value;
    });
  });
}

function renderSelectors() {
  // 仅在浏览器环境中渲染
  if (typeof window === 'undefined') return;
  
  const opts = state.columns.map((c) => `<option value="${c}" ${c === state.targetCol ? "selected" : ""}>${c}</option>`).join("");
  els.targetCol.innerHTML = opts;
  els.plotXCol.innerHTML = state.columns.filter((c) => c !== state.targetCol).map((c) => `<option value="${c}">${c}</option>`).join("");
}

function drawChart() {
  // 仅在浏览器环境中渲染
  if (typeof window === 'undefined') return;
  
  const r = state.result;
  const xCol = els.plotXCol.value || r.xCols[0];
  const idx = r.xCols.indexOf(xCol);
  if (idx < 0) return;

  const points = r.rows.map((row, i) => ({ x: row.x[idx], y: r.yArr[i], yHat: r.yHat[i] })).sort((a, b) => a.x - b.x);
  const scatter = points.map((p) => ({ x: p.x, y: p.y }));
  const line = points.map((p) => ({ x: p.x, y: p.yHat }));

  const ctx = document.querySelector("#chart");
  if (state.chart) state.chart.destroy();
  state.chart = new Chart(ctx, {
    type: "scatter",
    data: {
      datasets: [
        {
          label: "样本散点",
          data: scatter,
          backgroundColor: "rgba(59,130,246,0.7)"
        },
        {
          label: "拟合曲线",
          data: line,
          type: "line",
          borderColor: "#ef4444",
          pointRadius: 0
        }
      ]
    },
    options: {
      responsive: true,
      plugins: { legend: { position: "bottom" } },
      scales: {
        x: { title: { display: true, text: xCol } },
        y: { title: { display: true, text: state.targetCol } }
      }
    }
  });
}

function exportResultCsv() {
  // 仅在浏览器环境中执行
  if (typeof window === 'undefined') return;
  
  if (!state.result) {
    alert("请先运行回归。");
    return;
  }
  const r = state.result;
  
  // 生成回归方程
  const names = ["Intercept", ...r.xCols];
  const getVariableName = (name, index) => {
    if (index === 0) return "截距";
    const colName = r.xCols[index - 1];
    const transform = state.transforms[colName] || "none";
    switch (transform) {
      case "log": return `ln(${colName})`;
      case "square": return `${colName}²`;
      case "sqrt": return `√${colName}`;
      case "zero": return `0`;
      default: return colName;
    }
  };
  
  const terms = [];
  r.coefStats.forEach((c, i) => {
    const coef = safeFixed(c.b, 7);
    const varName = getVariableName(names[i], i);
    
    if (i === 0) {
      terms.push(`${coef}`);
    } else {
      const sign = coef.startsWith('-') ? '' : '+';
      const absCoef = coef.startsWith('-') ? coef : '+' + coef;
      terms.push(`${absCoef}×${varName}`);
    }
  });
  
  let equation = `${state.targetCol} = ${terms[0]}`;
  for (let i = 1; i < terms.length; i++) {
    equation += `\n  ${terms[i]}`;
  }
  
  // 生成CSV行
  const rows = [
    ["回归方程"],
    [equation],
    [],
    ["指标", "值"],
    ["样本数", r.n],
    ["R²", r.r2.toFixed(7)],
    ["调整R²", r.adjR2.toFixed(7)],
    ["F统计量", r.fStat.toFixed(7)],
    ["F的p值", r.pF.toFixed(7)],
    [],
    ["变量", "系数", "标准误", "t值", "p值"],
    ...r.coefStats.map((c, i) => {
      const varName = getVariableName(names[i], i);
      return [varName, c.b.toFixed(7), c.se.toFixed(7), c.t.toFixed(7), c.pVal.toFixed(7)];
    })
  ];
  
  const csv = rows.map((line) => line.join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "regression_result.csv";
  a.click();
  URL.revokeObjectURL(url);
}

function runRegressionWithTransforms(yTransform, xTransforms) {
  const yCol = state.targetCol;
  const xCols = state.columns.filter((c) => c !== yCol);
  const rows = [];
  
  state.rawRows.forEach((row) => {
    let y = row[yCol];
    y = applyTransform(y, yTransform);
    if (!Number.isFinite(y)) return;
    
    const x = [];
    for (const col of xCols) {
      const type = xTransforms[col] || "none";
      const v = applyTransform(row[col], type);
      if (!Number.isFinite(v)) return;
      x.push(v);
    }
    rows.push({ y, x, origin: row });
  });
  
  if (rows.length === 0) return null;
  
  const n = rows.length;
  const p = xCols.length;
  if (n <= p + 1) return null;

  try {
    const X = rows.map((r) => [1, ...r.x]);
    const y = rows.map((r) => [r.y]);
    const Xt = math.transpose(X);
    const XtX = math.multiply(Xt, X);
    const XtXInv = math.inv(XtX);
    const beta = math.multiply(math.multiply(XtXInv, Xt), y);
    const yHat = math.multiply(X, beta).valueOf().map((v) => v[0]);
    const yArr = y.map((v) => v[0]);
    const yMean = math.mean(yArr);

    let sse = 0;
    let sst = 0;
    for (let i = 0; i < n; i += 1) {
      sse += (yArr[i] - yHat[i]) ** 2;
      sst += (yArr[i] - yMean) ** 2;
    }
    const ssr = sst - sse;
    const r2 = sst === 0 ? 1 : 1 - sse / sst;
    const adjR2 = 1 - ((1 - r2) * (n - 1)) / (n - p - 1);

    const dfModel = p;
    const dfError = n - p - 1;
    const msr = ssr / dfModel;
    const mse = sse / dfError;
    const fStat = msr / mse;
    const pF = 1 - fCdf(fStat, dfModel, dfError);

    return {
      adjR2,
      r2,
      fStat,
      pF,
      n
    };
  } catch (error) {
    return null;
  }
}

function generateTransformCombinations() {
  const yCol = state.targetCol;
  const xCols = state.columns.filter((c) => c !== yCol);
  // 限制变量数量，最多处理10个自变量，避免组合数爆炸
  const limitedXCols = xCols.slice(0, 10);
  const yTransforms = ["none", "log", "square", "sqrt"];
  const xTransforms = ["none", "log", "square", "sqrt", "zero"];
  
  const combinations = [];
  
  // 遍历因变量的所有可能变换（不包括清零）
  for (const yTransform of yTransforms) {
    // 生成自变量的所有可能变换组合
    const generateXTransforms = (index, current) => {
      if (index === limitedXCols.length) {
        // 对于未处理的变量，使用默认变换
        const fullTransforms = { ...current };
        xCols.slice(limitedXCols.length).forEach(col => {
          fullTransforms[col] = "none";
        });
        combinations.push({ yTransform, xTransforms: fullTransforms });
        return;
      }
      
      const col = limitedXCols[index];
      for (const transform of xTransforms) {
        current[col] = transform;
        generateXTransforms(index + 1, current);
      }
    };
    
    generateXTransforms(0, {});
  }
  
  return combinations;
}

function autoOptimize() {
  // 仅在浏览器环境中执行
  if (typeof window === 'undefined') return;
  
  if (!state.columns.length || state.rawRows.length === 0) {
    alert("请先加载数据。");
    return;
  }
  
  const xCols = state.columns.filter((c) => c !== state.targetCol);
  if (xCols.length > 10) {
    els.optimizeResult.innerHTML = `<p>变量数量较多，将只对前10个自变量进行变换分析，以提高计算速度...</p>`;
  } else {
    els.optimizeResult.innerHTML = "<p>正在分析可能的变换组合，请稍候...</p>";
  }
  
  setTimeout(() => {
    try {
      const combinations = generateTransformCombinations();
      const results = [];
      const maxCombinations = 1000; // 限制最大组合数
      const actualCombinations = combinations.slice(0, maxCombinations);
      
      for (const combo of actualCombinations) {
        const result = runRegressionWithTransforms(combo.yTransform, combo.xTransforms);
        if (result) {
          results.push({ ...combo, ...result });
        }
      }
      
      if (results.length === 0) {
        els.optimizeResult.innerHTML = "<p>无法找到有效的变换组合。</p>";
        return;
      }
      
      // 按调整R²排序
      results.sort((a, b) => b.adjR2 - a.adjR2);
      
      // 取前5个最优结果
      const topResults = results.slice(0, 5);
      
      let html = "<h3>最优变换策略（按调整R²排序）</h3>";
      
      topResults.forEach((result, index) => {
        const transformDesc = [];
        // 添加因变量及其变换
        const yTransformName = result.yTransform === "log" ? "ln" : result.yTransform === "none" ? "无" : result.yTransform;
        transformDesc.push(`因变量(${state.targetCol}): ${yTransformName}`);
        
        const xTransforms = Object.entries(result.xTransforms)
          .filter(([_, transform]) => transform !== "none")
          .map(([col, transform]) => {
            const transformName = transform === "log" ? "ln" : transform;
            return `${col}: ${transformName}`;
          });
        
        transformDesc.push(...xTransforms);
        
        html += `
          <div class="optimize-item">
            <h4>策略 ${index + 1}</h4>
            <p>变换: ${transformDesc.length > 0 ? transformDesc.join(", ") : "无"}</p>
            <div>
              <span class="optimize-metric">调整R²: ${safeFixed(result.adjR2, 4)}</span>
              <span class="optimize-metric">R²: ${safeFixed(result.r2, 4)}</span>
              <span class="optimize-metric">F统计量: ${safeFixed(result.fStat, 4)}</span>
              <span class="optimize-metric">F的p值: ${safeFixed(result.pF, 6)}</span>
            </div>
            <button class="apply-transform" data-index="${index}">应用此策略</button>
          </div>
        `;
      });
      
      els.optimizeResult.innerHTML = html;
      
      // 添加应用策略的事件监听
      document.querySelectorAll(".apply-transform").forEach((btn) => {
        btn.addEventListener("click", () => {
          const index = parseInt(btn.dataset.index);
          const best = topResults[index];
          
          // 应用因变量和自变量变换
          state.yTransform = best.yTransform;
          state.transforms = best.xTransforms;
          renderTransformSelectors();
          alert("已应用最优变换策略。请点击'运行回归'查看结果。");
        });
      });
    } catch (error) {
      els.optimizeResult.innerHTML = `<p>分析失败：${error.message}</p>`;
    }
  }, 100);
}

function initWithData(headers, rows, name = "") {
  state.columns = headers;
  state.rawRows = rows;
  // 选择最后一个列作为因变量，避免选择常数变量
  state.targetCol = headers[headers.length - 1];
  state.transforms = {};
  state.yTransform = "none";
  state.result = null;
  
  // 仅在浏览器环境中更新DOM元素
  if (typeof window !== 'undefined') {
    els.fileInfo.textContent = `已加载：${name || "CSV 数据"}，样本 ${rows.length} 行，变量 ${headers.length} 列`;
    renderSelectors();
    renderTransformSelectors();
    renderTable();
    els.metrics.innerHTML = "";
    els.equation.textContent = "";
    els.coefTableWrap.innerHTML = "";
    els.optimizeResult.innerHTML = "";
  }
}

// 仅在浏览器环境中添加事件监听器
if (typeof window !== 'undefined') {
  els.csvFile.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    try {
      const { headers, rows } = parseCsv(text);
      initWithData(headers, rows, file.name);
    } catch (err) {
      alert(err.message);
    }
  });

  els.targetCol.addEventListener("change", () => {
    state.targetCol = els.targetCol.value;
    state.transforms = {};
    state.yTransform = "none";
    state.result = null;
    renderSelectors();
    renderTransformSelectors();
    renderTable();
    els.metrics.innerHTML = "";
    els.equation.textContent = "";
    els.coefTableWrap.innerHTML = "";
    els.optimizeResult.innerHTML = "";
  });

  els.runBtn.addEventListener("click", () => {
    try {
      runRegression();
      renderMetrics();
      renderEquation();
      renderCoefTable();
      drawChart();
    } catch (err) {
      alert(`回归失败：${err.message}`);
    }
  });

  els.plotXCol.addEventListener("change", () => {
    if (state.result) drawChart();
  });

  els.exportBtn.addEventListener("click", exportResultCsv);

  els.autoOptimizeBtn.addEventListener("click", autoOptimize);

  // API接收模式事件监听器
  if (els.browseFolder) {
    els.browseFolder.addEventListener("click", () => {
      // 在Electron环境中，通过IPC与主进程通信选择文件夹
      if (typeof window.electron !== 'undefined' && window.electron.ipcRenderer) {
        // 发送打开文件夹对话框的请求
        window.electron.ipcRenderer.send('open-folder-dialog');
        
        // 监听对话框结果
        const handleDialogResult = (event, result) => {
          if (!result.canceled && result.filePaths.length > 0) {
            els.exportFolder.value = result.filePaths[0];
          }
          // 移除监听器，避免重复绑定
          window.electron.ipcRenderer.removeListener('folder-dialog-result', handleDialogResult);
        };
        
        // 添加监听器
        window.electron.ipcRenderer.on('folder-dialog-result', handleDialogResult);
      } else {
        // 在浏览器环境中，使用输入框
        alert('请手动输入目标文件夹路径');
      }
    });
  }

  if (els.startApi) {
    els.startApi.addEventListener("click", () => {
      const apiUrl = els.apiUrl.value || 'http://localhost:3002';
      const exportFolder = els.exportFolder.value || '';
      
      // 启动API服务器
      if (typeof window.electron !== 'undefined' && window.electron.ipcRenderer) {
        window.electron.ipcRenderer.send('start-api-server', { apiUrl, exportFolder });
        els.apiStatus.textContent = 'API服务器启动中...';
        els.startApi.disabled = true;
        els.stopApi.disabled = false;
      } else {
        // 在浏览器环境中，无法直接启动Node.js服务器
        alert('API接收模式仅在Electron应用中可用');
      }
    });
  }

  if (els.stopApi) {
    els.stopApi.addEventListener("click", () => {
      // 停止API服务器
      if (typeof window.electron !== 'undefined' && window.electron.ipcRenderer) {
        window.electron.ipcRenderer.send('stop-api-server');
        els.apiStatus.textContent = 'API服务器已停止';
        els.startApi.disabled = false;
        els.stopApi.disabled = true;
      }
    });
  }

  // 定期检查最近接收的CSV文件并预览
  setInterval(() => {
    if (typeof window.electron !== 'undefined' && window.electron.ipcRenderer) {
      window.electron.ipcRenderer.send('check-recent-csv');
    }
  }, 5000);

  // 监听最近CSV文件的预览数据
  if (typeof window.electron !== 'undefined' && window.electron.ipcRenderer) {
    window.electron.ipcRenderer.on('recent-csv-data', (event, csvData) => {
      if (csvData && els.csvPreview) {
        // 解析CSV并生成预览表格
        try {
          const { headers, rows } = parseCsv(csvData);
          let tableHtml = '<table><thead><tr>';
          headers.forEach(header => {
            tableHtml += `<th>${header}</th>`;
          });
          tableHtml += '</tr></thead><tbody>';
          
          // 只显示前5行数据
          const previewRows = rows.slice(0, 5);
          previewRows.forEach(row => {
            tableHtml += '<tr>';
            headers.forEach(header => {
              tableHtml += `<td>${row[header] || ''}</td>`;
            });
            tableHtml += '</tr>';
          });
          tableHtml += '</tbody></table>';
          els.csvPreview.innerHTML = tableHtml;
        } catch (error) {
          console.error('预览CSV失败:', error);
        }
      }
    });
    
    // 监听API服务器状态
    window.electron.ipcRenderer.on('api-server-status', (event, status) => {
      if (els.apiStatus) {
        els.apiStatus.textContent = status;
      }
    });
  }
}

// 寻找最优变换策略
function findBestTransformStrategy() {
  const xCols = state.columns.filter((c) => c !== state.targetCol);
  const yTransforms = ["none", "log", "square", "sqrt"];
  const xTransforms = ["none", "log", "square", "sqrt", "zero"];
  
  let bestR2 = -Infinity;
  let bestStrategy = { yTransform: "none", transforms: {} };
  
  // 初始化默认变换
  const defaultTransforms = {};
  xCols.forEach(col => {
    defaultTransforms[col] = "none";
  });
  
  // 遍历所有可能的因变量变换
  for (const yTransform of yTransforms) {
    // 为每个因变量变换，遍历自变量的可能变换组合
    // 为了避免计算量过大，只对前5个自变量进行变换尝试
    const limitedXCols = xCols.slice(0, 5);
    const numCombinations = Math.pow(xTransforms.length, limitedXCols.length);
    
    for (let i = 0; i < numCombinations; i++) {
      const currentTransforms = { ...defaultTransforms };
      
      // 生成当前组合的变换策略
      let temp = i;
      for (const col of limitedXCols) {
        currentTransforms[col] = xTransforms[temp % xTransforms.length];
        temp = Math.floor(temp / xTransforms.length);
      }
      
      // 应用变换策略
      state.yTransform = yTransform;
      state.transforms = currentTransforms;
      
      // 运行回归
      try {
        runRegression();
        if (state.result && state.result.r2 > bestR2) {
          bestR2 = state.result.r2;
          bestStrategy = { yTransform, transforms: { ...currentTransforms } };
        }
      } catch (e) {
        // 忽略计算错误
      }
    }
  }
  
  return bestStrategy;
}

// 模块导出（仅在Node.js环境中）
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseCsv,
    runRegression,
    exportResultCsv,
    state,
    initWithData,
    applyTransform,
    safeFixed,
    sigStars,
    buildTransformed,
    findBestTransformStrategy
  };
}