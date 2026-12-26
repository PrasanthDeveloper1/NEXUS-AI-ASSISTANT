'use strict';
// NEXUS Native Desktop Tools Schema (Phase 1)
// Formal tool definitions conforming to Anthropic and OpenAI schemas.
// Allows models to invoke structured actions directly without regex parsing.

const DESKTOP_TOOLS = [
  {
    name: 'click',
    description: 'Click on a UI control or screen coordinates. Prefer element_id from the controls list; fallback to x, y normalized coordinates [0.0 - 1.0] from the screenshot.',
    parameters: {
      type: 'object',
      properties: {
        element_id: {
          type: 'number',
          description: 'The numeric ID of the UI element from the controls list.'
        },
        x: {
          type: 'number',
          description: 'Normalized horizontal coordinate [0.0 - 1.0] from the top-left of the screen.'
        },
        y: {
          type: 'number',
          description: 'Normalized vertical coordinate [0.0 - 1.0] from the top-left of the screen.'
        },
        button: {
          type: 'string',
          enum: ['left', 'right', 'double'],
          description: 'Mouse click type (default is "left").'
        },
        text: {
          type: 'string',
          description: 'Optional text label of the control to click if element_id is unknown.'
        }
      }
    }
  },
  {
    name: 'open_app',
    description: 'Launch or switch to a Windows application by name (e.g., "WhatsApp", "Notepad", "Calculator", "Spotify", "Settings").',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'The name of the application to open (e.g. "WhatsApp", "Notepad", "Calculator").'
        }
      },
      required: ['name']
    }
  },
  {
    name: 'open_url',
    description: 'Open a web URL in a browser or a Windows URI protocol scheme (e.g. "https://google.com", "ms-settings:personalization").',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'The URL or ms-settings: URI to open.'
        },
        in_browser: {
          type: 'string',
          description: 'Optional browser name (e.g. "Chrome", "Edge", "Firefox").'
        }
      },
      required: ['url']
    }
  },
  {
    name: 'type_text',
    description: 'Type text into the currently focused control or into a specified element.',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'The text string to type.'
        },
        element_id: {
          type: 'number',
          description: 'Optional element ID to focus and click before typing.'
        },
        clear_first: {
          type: 'boolean',
          description: 'Whether to select all (ctrl+a) and clear existing text before typing.'
        },
        submit: {
          type: 'boolean',
          description: 'Whether to press Enter immediately after typing.'
        },
        x: {
          type: 'number',
          description: 'Optional normalized horizontal coordinate [0.0 - 1.0] of the input field to click before typing.'
        },
        y: {
          type: 'number',
          description: 'Optional normalized vertical coordinate [0.0 - 1.0] of the input field to click before typing.'
        },
        text_target: {
          type: 'string',
          description: 'Optional visible label of the field to focus before typing.'
        }
      },
      required: ['text']
    }
  },
  {
    name: 'press_keys',
    description: 'Press a keyboard shortcut or key combination (e.g., "enter", "ctrl+f", "ctrl+n", "ctrl+t", "esc", "tab", "down").',
    parameters: {
      type: 'object',
      properties: {
        keys: {
          type: 'string',
          description: 'Key combination separated by plus (e.g. "ctrl+f", "enter", "ctrl+n").'
        }
      },
      required: ['keys']
    }
  },
  {
    name: 'scroll',
    description: 'Scroll the active window or control up or down.',
    parameters: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'Direction to scroll.'
        },
        amount: {
          type: 'number',
          description: 'Number of scroll units or pages (default 1).'
        },
        element_id: {
          type: 'number',
          description: 'Optional element ID to hover over before scrolling.'
        },
        x: {
          type: 'number',
          description: 'Optional horizontal coordinate to hover over before scrolling.'
        },
        y: {
          type: 'number',
          description: 'Optional vertical coordinate to hover over before scrolling.'
        }
      },
      required: ['direction']
    }
  },
  {
    name: 'wait',
    description: 'Pause for a given number of milliseconds to allow the window, animation, or web page to settle.',
    parameters: {
      type: 'object',
      properties: {
        ms: {
          type: 'number',
          description: 'Milliseconds to wait (e.g. 1000).'
        }
      },
      required: ['ms']
    }
  },
  {
    name: 'finish',
    description: 'Signal that the user goal has been accomplished. Must only be called after inspecting screen changes and verifying success.',
    parameters: {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Short spoken sentence describing what was completed (max 10 words).'
        },
        verified: {
          type: 'boolean',
          description: 'True if you visually verified that the action succeeded on screen.'
        }
      },
      required: ['summary', 'verified']
    }
  },
  // All-rounder PC, file, browser-DOM, window, clipboard & shell tools
  // (inspired by DesktopCommanderMCP, Windows-MCP, and Stagehand).
  {
    name: 'find_files',
    description: 'Search the local index of accessible files and folders by name. Ask the user to choose between ambiguous matches.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Filename or keyword to search for.' },
        kind: { type: 'string', enum: ['folder', 'pdf', 'image', 'document', 'video', 'audio', 'archive', 'spreadsheet', 'slides'], description: 'Optional file type filter.' }
      },
      required: ['query']
    }
  },
  {
    name: 'open_file',
    description: 'Open a file returned by find_files by its 1-based result index, or by explicit path inside user home.',
    parameters: {
      type: 'object',
      properties: {
        index: { type: 'number', description: '1-based index from find_files results.' },
        path: { type: 'string', description: 'Optional file path inside your home directory.' }
      }
    }
  },
  {
    name: 'list_dir',
    description: 'List files and folders inside a directory path (faster than opening File Explorer).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path (e.g., Desktop, Downloads, or full path).' }
      }
    }
  },
  {
    name: 'read_file',
    description: 'Read text contents from a local file (.txt, .md, .json, .csv, .log, .docx, .pdf).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the file to read.' },
        max_chars: { type: 'number', description: 'Maximum characters to return (default 4000).' }
      },
      required: ['path']
    }
  },
  {
    name: 'write_file',
    description: 'Create or write text to a local file inside your home folder (requires consent for overwrite/scripts).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path (supports Desktop/, Documents/, or full path in user home).' },
        content: { type: 'string', description: 'Text content to write.' },
        append: { type: 'boolean', description: 'Set true to append instead of overwriting.' }
      },
      required: ['path', 'content']
    }
  },
  {
    name: 'clipboard',
    description: 'Read or write the Windows clipboard text directly.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['read', 'write'], description: 'Whether to read or write the clipboard.' },
        text: { type: 'string', description: 'Text to place on the clipboard when action is write.' }
      },
      required: ['action']
    }
  },
  {
    name: 'window_control',
    description: 'Manage desktop windows directly: list open windows, focus, minimize, maximize, restore, snap_left, snap_right, or close.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'focus', 'minimize', 'maximize', 'restore', 'snap_left', 'snap_right', 'close'], description: 'Window management action.' },
        name: { type: 'string', description: 'Target application or window title substring.' }
      },
      required: ['action']
    }
  },
  {
    name: 'system_info',
    description: 'Read live PC status (CPU load, free/total RAM, disk drives, battery, OS uptime) in one step.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'run_command',
    description: 'Execute a Windows PowerShell command (always asks confirmation first when safety checks are on).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'PowerShell command to execute.' }
      },
      required: ['command']
    }
  },
  {
    name: 'dom_click',
    description: 'Click a live web page control listed under Browser control id (when browser CDP is active).',
    parameters: {
      type: 'object',
      properties: {
        control_id: { type: 'number', description: 'Numeric Browser control id.' },
        text: { type: 'string', description: 'Fallback button/link label if control_id omitted.' }
      }
    }
  },
  {
    name: 'dom_type',
    description: 'Type into a live web page input listed under Browser control id (when browser CDP is active).',
    parameters: {
      type: 'object',
      properties: {
        control_id: { type: 'number', description: 'Numeric Browser control id.' },
        text: { type: 'string', description: 'Text to type.' },
        clear_first: { type: 'boolean', description: 'Clear existing text first.' },
        submit: { type: 'boolean', description: 'Press Enter / submit after typing.' }
      },
      required: ['text']
    }
  },
  {
    name: 'dom_select',
    description: 'Choose an option by visible label inside a web page <select> dropdown (when browser CDP or Chrome Extension is active).',
    parameters: {
      type: 'object',
      properties: {
        control_id: { type: 'number', description: 'Numeric Browser control id of the dropdown.' },
        option: { type: 'string', description: 'Visible option label or value to select.' }
      },
      required: ['option']
    }
  },
  {
    name: 'dom_scroll',
    description: 'Scroll the active browser web page up or down smoothly via DOM/CDP.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction.' }
      },
      required: ['direction']
    }
  },
  {
    name: 'browser_tab',
    description: 'Manage Chrome/Edge tabs, bookmarks, and history directly via the NEXUS Chrome Extension Bridge.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'open', 'switch', 'close', 'reopen_closed', 'pin', 'unpin', 'bookmarks', 'history'], description: 'Tab/browser operation.' },
        query: { type: 'string', description: 'Tab title, URL substring, bookmark query, or history query.' },
        url: { type: 'string', description: 'URL when opening a new tab.' }
      },
      required: ['action']
    }
  },
  {
    name: 'uia_act',
    description: 'Invoke, toggle, or select a native Windows UI Automation control by Name or AutomationId without brittle screen clicks.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['invoke', 'toggle', 'select'], description: 'UIA pattern action.' },
        name: { type: 'string', description: 'Control display Name.' },
        automation_id: { type: 'string', description: 'Control AutomationId.' },
        value: { type: 'string', description: 'Selection item label when action is select.' }
      },
      required: ['action']
    }
  },
  {
    name: 'double_click',
    description: 'Double-click left mouse button at normalized [x, y] or element_id (use to open desktop icons or list items when needed).',
    parameters: {
      type: 'object',
      properties: {
        element_id: { type: 'number', description: 'Numeric UI element ID.' },
        x: { type: 'number', description: 'Normalized horizontal coordinate [0.0 - 1.0].' },
        y: { type: 'number', description: 'Normalized vertical coordinate [0.0 - 1.0].' }
      }
    }
  },
  {
    name: 'right_click',
    description: 'Right-click at normalized [x, y] or element_id to open context menu.',
    parameters: {
      type: 'object',
      properties: {
        element_id: { type: 'number', description: 'Numeric UI element ID.' },
        x: { type: 'number', description: 'Normalized horizontal coordinate [0.0 - 1.0].' },
        y: { type: 'number', description: 'Normalized vertical coordinate [0.0 - 1.0].' }
      }
    }
  }
];

// Formats tools for Anthropic Messages API
function getAnthropicTools() {
  return DESKTOP_TOOLS.map((t, idx) => {
    const isLast = idx === DESKTOP_TOOLS.length - 1;
    const tool = {
      name: t.name,
      description: t.description,
      input_schema: t.parameters
    };
    // Cache the entire tool block using Anthropic prompt caching
    if (isLast) {
      tool.cache_control = { type: 'ephemeral' };
    }
    return tool;
  });
}

// Formats tools for OpenAI / llama-server chat completions API
function getOpenAITools() {
  return DESKTOP_TOOLS.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }
  }));
}

// Formats tools for Google Gemini (@google/genai)
function getGeminiTools() {
  return [
    {
      functionDeclarations: DESKTOP_TOOLS.map(t => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }))
    }
  ];
}

// Maps a native structured tool call { name, args } to NEXUS's internal action format
function mapToolCallToNEXUSAction(toolCall) {
  if (!toolCall || !toolCall.name) return null;
  const name = String(toolCall.name).trim();
  const args = typeof toolCall.args === 'object' && toolCall.args !== null ? { ...toolCall.args } : {};

  switch (name) {
    case 'click':
      return {
        name: 'click',
        args: {
          id: args.element_id != null ? args.element_id : args.id,
          x: args.x,
          y: args.y,
          button: args.button === 'double' ? 'left' : (args.button || 'left'),
          double: Boolean(args.double || args.button === 'double'),
          text: args.text
        }
      };

    case 'open_app':
      return {
        name: 'open_app',
        args: {
          name: args.name
        }
      };

    case 'open_url':
      return {
        name: 'open_url',
        args: {
          url: args.url,
          in: args.in_browser || args.in
        }
      };

    case 'type_text':
    case 'type':
      return {
        name: 'type',
        args: {
          text: args.text || '',
          id: args.element_id != null ? args.element_id : args.id,
          x: args.x,
          y: args.y,
          text_target: args.text_target,
          clear: args.clear_first != null ? args.clear_first : args.clear,
          submit: args.submit || false
        }
      };

    case 'press_keys':
    case 'press':
      return {
        name: 'press',
        args: {
          keys: args.keys || ''
        }
      };

    case 'scroll':
      return {
        name: 'scroll',
        args: {
          direction: args.direction || 'down',
          amount: args.amount != null ? args.amount : 1,
          id: args.element_id != null ? args.element_id : args.id,
          x: args.x,
          y: args.y
        }
      };

    case 'wait':
      return {
        name: 'wait',
        args: {
          ms: args.ms || 1000,
          seconds: args.ms ? args.ms / 1000 : (args.seconds || 1)
        }
      };

    case 'finish':
      return {
        name: 'finish',
        done: true,
        args: {
          summary: args.summary || 'Done.',
          // A model must explicitly attest that it checked the resulting UI.
          // Missing verification must never be treated as success.
          verified: args.verified === true
        }
      };

    case 'dom_click':
      return {
        name: 'dom_click',
        args: {
          control_id: args.control_id != null ? args.control_id : args.id,
          text: args.text
        }
      };

    case 'dom_type':
      return {
        name: 'dom_type',
        args: {
          control_id: args.control_id != null ? args.control_id : args.id,
          text: args.text || '',
          clear: args.clear_first != null ? args.clear_first : args.clear,
          submit: Boolean(args.submit)
        }
      };

    case 'dom_select':
      return {
        name: 'dom_select',
        args: {
          control_id: args.control_id != null ? args.control_id : args.id,
          text: args.option || args.text || ''
        }
      };

    case 'dom_scroll':
      return {
        name: 'dom_scroll',
        args: {
          direction: args.direction || 'down'
        }
      };

    case 'double_click':
      return {
        name: 'double_click',
        args: {
          id: args.element_id != null ? args.element_id : args.id,
          x: args.x,
          y: args.y
        }
      };

    case 'right_click':
      return {
        name: 'right_click',
        args: {
          id: args.element_id != null ? args.element_id : args.id,
          x: args.x,
          y: args.y
        }
      };

    case 'uia_act':
      return {
        name: 'uia_act',
        args: {
          action: args.action || 'invoke',
          name: args.name || '',
          automationId: args.automation_id || args.automationId || '',
          value: args.value || ''
        }
      };

    case 'read_file':
      return {
        name: 'read_file',
        args: {
          path: args.path || '',
          max_chars: args.max_chars
        }
      };

    case 'write_file':
      return {
        name: 'write_file',
        args: {
          path: args.path || '',
          content: args.content != null ? String(args.content) : '',
          append: Boolean(args.append)
        }
      };

    default:
      // Direct pass-through for find_files, open_file, list_dir, clipboard, window_control, system_info, run_command, web_search, drag
      return {
        name,
        args
      };
  }
}

// Export tools in standardized Model Context Protocol (MCP) Tool schema format
function getMCPTools() {
  return DESKTOP_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters
  }));
}

// Build a strict JSON Schema constraining a local model output to { action, args }
function buildLocalToolJsonSchema() {
  return {
    type: 'object',
    properties: {
      think: { type: 'string' },
      action: { type: 'string', enum: DESKTOP_TOOLS.map((t) => t.name) },
      args: { type: 'object' }
    },
    required: ['action', 'args'],
    additionalProperties: false
  };
}

module.exports = {
  DESKTOP_TOOLS,
  getAnthropicTools,
  getOpenAITools,
  getGeminiTools,
  getMCPTools,
  buildLocalToolJsonSchema,
  mapToolCallToNEXUSAction
};
