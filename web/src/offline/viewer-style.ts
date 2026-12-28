export const STYLE = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2630;background:#eef1f4}
.app{display:grid;grid-template-rows:auto 1fr;height:100vh}
.top{display:flex;align-items:center;gap:18px;padding:8px 16px;background:#0f1923;color:#e8eef4;border-bottom:1px solid #253445}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;white-space:nowrap;color:#c9d6e2}
.logo{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:6px;background:#1f8a9e;color:#fff;font-size:11px;font-weight:700}
.title{min-width:0;flex:1}
.title h1{margin:0;font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta{color:#9fb1c3;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.readonly{font-size:12px;padding:4px 10px;border:1px solid #3f8fa3;border-radius:999px;color:#9fe0ee;white-space:nowrap}
.stage{display:grid;grid-template-columns:minmax(0,1fr) 380px;min-height:0}
.viewport{position:relative;min-width:0;min-height:0;overflow:hidden}
.viewport canvas{display:block;width:100%;height:100%}
.toolbar{position:absolute;top:12px;left:12px;display:flex;gap:4px;background:rgba(15,25,35,.82);padding:4px;border-radius:8px;border:1px solid #2b3b4c}
.tool{font:inherit;font-size:12px;color:#dce6ef;background:transparent;border:0;border-radius:5px;padding:4px 10px;cursor:pointer}
.tool:hover{background:#25374a}
.legend{position:absolute;left:12px;bottom:12px;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;max-width:calc(100% - 24px);background:rgba(15,25,35,.82);color:#dce6ef;padding:6px 10px;border-radius:8px;border:1px solid #2b3b4c;font-size:12px}
.key{display:inline-flex;align-items:center;gap:6px}.key i,.support-row i{display:inline-block;width:10px;height:10px;border-radius:2px}
.axes-note{color:#9fb1c3}
.labels{position:absolute;inset:0;pointer-events:none}
.chip{position:absolute;left:0;top:0;pointer-events:auto;font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#e8f6fa;background:rgba(18,32,44,.88);border:1px solid #3f8fa3;border-radius:4px;padding:3px 5px;cursor:pointer;white-space:nowrap}
.chip:hover{background:#1f8a9e}
.tip{position:absolute;pointer-events:none;background:#0f1923;color:#fff;font-size:12px;padding:4px 8px;border-radius:4px;border:1px solid #3a4c5e;white-space:nowrap}
.side{overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px;background:#f6f8fa;border-left:1px solid #d5dbe1}
.card{background:#fff;border:1px solid #d9e0e6;border-radius:8px;padding:10px 12px}
.card h2{margin:0 0 6px;font-size:13px;font-weight:650}
.card select{width:100%;font:inherit;padding:5px 6px;border:1px solid #c5ced7;border-radius:5px;background:#fff}
.muted{color:#5c6b79;margin:6px 0 0;font-size:12px}
.warn{color:#9a4a00;font-weight:600}
p.warn{margin:6px 0 0;font-size:12px}
.verdict-value{display:inline-block;font-weight:700;letter-spacing:.04em;padding:2px 10px;border-radius:4px;border:1px solid}
.verdict-value.pass{color:#11683f;border-color:#11683f;background:#e8f6ee}
.verdict-value.fail{color:#a32121;border-color:#a32121;background:#fbecec}
.verdict-value.incomplete{color:#8a5200;border-color:#8a5200;background:#fff4e0}
.verdict .ratio{margin-left:10px;font-variant-numeric:tabular-nums}
.verdict .warn .link{color:inherit;text-decoration:underline;margin-right:8px}
.range-review,.evidence dd{overflow-wrap:anywhere}
.evidence .fail{color:#a32121;font-weight:600}
.facts{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin:0}
.facts dt{color:#5c6b79}.facts dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.reactions{width:100%;border-collapse:collapse;margin-top:8px;font-size:12px}
.reactions th,.reactions td{border-bottom:1px solid #e3e8ed;padding:4px 6px;text-align:left}
.reactions thead th{color:#5c6b79;font-weight:600;text-align:right}.reactions thead th:first-child{text-align:left}
.reactions tbody th{font-weight:600;white-space:nowrap}
.num{text-align:right!important;font-variant-numeric:tabular-nums;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.pos{color:#0b6aa8}.neg{color:#b0461a}
.support-list{display:flex;flex-direction:column;max-height:240px;overflow:auto}
.support-row{display:grid;grid-template-columns:12px 44px 1fr;align-items:center;gap:6px;font:inherit;text-align:left;background:none;border:0;border-radius:4px;padding:4px 6px;cursor:pointer}
.support-row:hover{background:#eef3f7}.support-row.active{background:#fff3cf}
.support-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#3d4a57}
details summary{cursor:pointer;font-weight:650}
.notes{margin:8px 0 0;padding-left:18px;font-size:12px;max-height:260px;overflow:auto}
.notes li{margin:2px 0}.notes .fail{color:#a32121}
.selection{border-color:#e0b84a}
.tool:disabled{opacity:.4;cursor:default}.tool:disabled:hover{background:transparent}
.tool[aria-pressed=true]{background:#1f8a9e;color:#fff}
.sep{width:1px;margin:3px 4px;background:#33465a}
.hint{position:absolute;top:58px;left:12px;background:#1f8a9e;color:#fff;font-size:12px;font-weight:600;padding:5px 10px;border-radius:6px}
.chip.active{background:#ffc233;color:#14202b;border-color:#ffe08a;z-index:2}
.measure-label{position:absolute;left:0;top:0;font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#0c2a33;background:#4fd1e8;border-radius:4px;padding:4px 7px;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,.4)}
.key i.ring{background:transparent;border:2px solid #8fc1e3;border-radius:50%}
.bend-note{color:#cfe4f3}
.find input{width:100%;font:inherit;padding:6px 8px;border:1px solid #c5ced7;border-radius:5px}
.results{display:flex;flex-direction:column;margin-top:6px;max-height:220px;overflow:auto}
.result{display:grid;grid-template-columns:44px 1fr;gap:6px;font:inherit;text-align:left;background:none;border:0;border-radius:4px;padding:4px 6px;cursor:pointer}
.result:hover{background:#eef3f7}.result span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#3d4a57}
.sel-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}.sel-head h2{margin:0 0 4px}
.link{font:inherit;font-size:12px;color:#1f7a8c;background:none;border:0;cursor:pointer;padding:0}
.note{margin:6px 0 0;font-size:12px;color:#36556b;background:#eef6fb;border-left:3px solid #8fc1e3;padding:4px 8px}
.measure{border-color:#4fd1e8}
.scope{font-style:italic}
.selection .facts{margin-top:6px}
.comment-form{display:flex;flex-direction:column;gap:6px}
.comment-form input,.comment-form textarea{width:100%;font:inherit;padding:6px 8px;border:1px solid #c5ced7;border-radius:5px;resize:vertical}
.btn{font:inherit;font-size:12px;padding:5px 10px;border:1px solid #c5ced7;border-radius:5px;background:#fff;cursor:pointer}
.btn:disabled{opacity:.45;cursor:default}.btn.primary{background:#1f8a9e;border-color:#1f8a9e;color:#fff}
.comment-bar{display:flex;gap:6px;margin-top:8px}
.comment-list{margin:8px 0 0;padding-left:0;list-style:none;display:flex;flex-direction:column;gap:6px}
.comment-list li{border:1px solid #e3e8ed;border-radius:6px;padding:6px 8px}
.comment-head{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}.comment-head .muted{margin:0}
.comment-actions{margin-left:auto;display:flex;gap:8px}
.comment-text{margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
.comments{border-color:#9fc9d6}
.privacy summary{font-weight:600}
`;
