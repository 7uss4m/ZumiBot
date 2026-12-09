import * as React from 'react'
import * as ReactDOMBase from 'react-dom'
import * as ReactDOMClient from 'react-dom/client'
import * as jsxRuntime from 'react/jsx-runtime'

const ReactDOM = { ...ReactDOMBase, ...ReactDOMClient }

export interface ZumiReactRuntime {
  React: typeof React
  ReactDOM: typeof ReactDOM
  jsxRuntime: typeof jsxRuntime
}

declare global {
  interface Window {
    __ZUMI_REACT__?: ZumiReactRuntime
  }
}

window.__ZUMI_REACT__ = { React, ReactDOM, jsxRuntime }
