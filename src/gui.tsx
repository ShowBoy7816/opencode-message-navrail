import { Plugin, Style } from "@opencode/plugin/gui"
import { render } from "solid-js/web"
import css from "./navrail.css?inline"
import { NavRail } from "./navrail"

export default Plugin.define({
  i18n: {
    en: {
      "navrail.label": "Message navigation",
      "navrail.jump": "Jump to message {{index}}",
      "navrail.index": "#{{index}}",
      "navrail.hint": "Click to jump",
      "navrail.attachmentOnly": "(attachment only)",
      "navrail.toTop": "Jump to the first message",
      "navrail.toBottom": "Jump to the latest message",
      "navrail.loading": "Loading message {{index}}…",
    },
    zh: {
      "navrail.label": "消息导航",
      "navrail.jump": "跳转到第 {{index}} 条消息",
      "navrail.index": "#{{index}}",
      "navrail.hint": "点击跳转",
      "navrail.attachmentOnly": "（仅附件）",
      "navrail.toTop": "跳转到第一条消息",
      "navrail.toBottom": "跳转到最新消息",
      "navrail.loading": "正在加载第 {{index}} 条消息…",
    },
  },
  setup(ctx) {
    ctx.add(Style, css)

    const host = document.createElement("div")
    host.dataset["opencodeNavrail"] = ""
    document.body.append(host)

    const dispose = render(() => <NavRail ctx={ctx} />, host)

    return () => {
      dispose()
      host.remove()
    }
  },
})
