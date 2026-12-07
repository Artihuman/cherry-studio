/**
 * Wire contract for the Python renderer-as-server reverse RPC.
 *
 * `PythonService` broadcasts a request to the renderer that owns Pyodide, which
 * answers on `Python_ExecutionResponse`. Both sides and the preload bridge share
 * these shapes so the contract cannot drift per endpoint.
 */
export interface PythonExecutionRequest {
  id: string
  script: string
  context: Record<string, any>
  timeout: number
}

export interface PythonExecutionResponse {
  id: string
  result?: string
  error?: string
}
