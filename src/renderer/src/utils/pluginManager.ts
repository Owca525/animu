import { FilterPluginsParams, informationPluginFormat, playerPluginInstanceFormat, AnimeData, cardData, episodeList, episodeMetadata, playerData, PluginManagerFormat, informationPluginInstanceFormat, playerPluginFormat, PluginMetadataFormat, PluginLoadedFormat, WorkerWrapperInstance, containerData, pluginRepoExpanded, SearchResponse, serverStatusData, PluginConfigFormat, UserData, animulistProps } from "./types";
import { getPlayerPluginList, setInformationPlugin, setPlayerPlugin, setPluginRepo } from "./stores/plugins";
import { getConfig } from "./stores/config";
import { checkTimeDriffrentUnix, CreateSHA256, dateToUnix, detectIndex, getPluginsList, request, requestCloudflare, updateObject } from "./functions";
import semver from "semver";
import pluginFunctions from "./pluginFunctions.js?raw"
import { defaultConfigWeb, saveConfig } from "./FilesManager/config";
import { toast, updateToast } from "./context/ToastNotification";
import { unwrap } from "solid-js/store";

/* IFDEF PROD|DEBUG */
import logger from "./logger";
import { t } from "./i18n";
import { GetPluginConfig, SavePluginConfig } from "./FilesManager/pluginConfig";
/* ENDIF */

const workerPayloadMetadataExtractor = `
var window = {  location: ${JSON.stringify(location)} };

globalThis.window = window;

async function initial() {
  try {
    const mod = await import("SET_WORKER_URL");
    const loaded = new mod.default
    self.postMessage({
      ok: true,
      result: {
        metadata: loaded["metadata"],
        config: loaded["metadata"]["config"],
      },
    });
  } catch (err) {
    console.error("DummyLoader Error", err)
    self.postMessage({
      ok: false,
      error: err.message,
    });
  }
}
initial()
`

const WorkerPayload = `
const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;
const originalDebug = console.debug;

const originalFetch = this.fetch.bind(this);

const customFetch = async (input: RequestInfo | URL, init?: RequestInit) => {

  try {
    if (init && init["headers"]) {
      init.headers = {
        "animuHeader": JSON.stringify(init["headers"])
      }
    }
  } catch (error) {
    console.error("Failed Set header", error)
  }

  return originalFetch(input, init);
};

Object.defineProperty(this, 'fetch', {
  value: customFetch,
  writable: false,
  configurable: false
});

function CutTheText(str) {
  if (new TextEncoder().encode(str).length <= 64 * 1024) return str;
  return \`\${str.slice(0, 64)}...\`;
};

function convertMessageToString(str) {
    if (str instanceof Error) return \`\${str.message} \${str.cause} \${str.stack}\`;
    if (typeof str == "object") return CutTheText(JSON.stringify(str));
    return str;
}

function send_log(level, message) {
  self.postMessage({
    type: "log",
    level,
    message: message.map((v) => convertMessageToString(v)).join(" "),
  });
}

console.log = (...args) => {
    send_log("INFO", args);
    originalLog(...args);
};
console.error = (...args) => {
    send_log("ERROR", args);
    originalError(...args);
};
console.warn = (...args) => {
    send_log("WARNING", args);
    originalWarn(...args);
};
console.debug = (...args) => {
    send_log("DEBUG", debug);
    originalDebug(...args);
};


var window = {
    location: ${JSON.stringify(location)},
    global: this,
    request: async (...args) => await callMainProcess("request", args),
    yt_dlp: async (...args) => await callMainProcess("yt-dlp", args),
    requestCloudflare: async (...args) => await callMainProcess("requestCloudflare", args),
    savePluginConfig: async (...args) => await callMainProcess("saveConfig", args),
    getConfig: async () => await callMainProcess("getConfig", args),
    animuAppInfo: "PLEASE_REPLACE_ME_ANIMU_FOR_NEW_INFORMATION_WORKER",
    config: "CHANGE_TO_CONFIG_WHEN_ARE_PERMISIONS",
    serverPort: "CHANGE_TO_PORT_SERVER"
};

globalThis.window = window;

const AnimuPendingFunctions = new Map();

async function functionWrapper(values, func, id) {
    try {
        if (!values) values = {}

        const response = await func(...Object.values(values))
        self.postMessage({
                type: "RESULT",
                uuid: id,
                value: detectFunctionInObject(response),
            });
        } catch (error) {
            console.error("functionWrapper", error)
            self.postMessage({
                type: "RESULT",
                uuid: id,
                value: undefined,
            });
        }
    }

function detectFunctionInObject(object) {
    if (object == undefined) return undefined

    if (typeof object == "string") return object

    try {
        let endobject = Array.isArray(object) ? [] : {}
        if (Array.isArray(object)) {
            for (let index = 0; index < object.length; index++) {
                const element = object[index];
                endobject.push(detectFunctionInObject(element));
            }
        } else {
            for (const [key, value] of Object.entries(object)) {
                if (Array.isArray(value)) {
                    endobject = {
                        ...endobject,
                        [key]: detectFunctionInObject(value)
                    }
                    continue
                }

                if (typeof value == "function") {
                    const id = crypto.randomUUID();
                    AnimuPendingFunctions.set(id, async (values) => await functionWrapper(values, value, id));

                    endobject = {
                        ...endobject,
                        [key]: {
                            callbackID: id
                        }
                    }
                } else {
                    endobject = {
                        ...endobject,
                        [key]: value
                    }
                }
            }
        }

        return endobject;
    } catch (error) {
        return undefined
    }
}

async function wrapperFunction(func, value) {
    try {
        if (!value) value = {}
        if (typeof window["loadedPlugin"][func] != "function") return undefined

        return await window["loadedPlugin"][func](...Object.values(value))
    } catch (error) {
        console.error("Sandbox/wrapperFunction", error);
        return 
    }
}

self.onmessage = async (event) => {
    const data = event.data;

    if (data.type === "RESULT" && data.uuid) {
        const resolve = AnimuPendingFunctions.get(data.uuid);
        if (!resolve) return
        resolve(data.value);
        if (!data["stay"]) AnimuPendingFunctions.delete(data.uuid);
    }

    if (data.type === "CONFIG") {
        window["config"] = data.value
    }
        
    if (data.type === "RUN_FUNCTION") {
        const values = detectFunctionInObject(await wrapperFunction(data["func"], data["value"]))
        self.postMessage({
            type: "RESULT",
            value: values != undefined ? JSON.parse(JSON.stringify(values)) : values,
            uuid: data["uuid"],
            func: data["func"],
            stay: data["stay"]
        });
    }
    
    if (data.type === "CLEAR_CACHCE") {
        if (!data["value"]) return

        data["value"].forEach((v) => {
            if (AnimuPendingFunctions.get(v)) AnimuPendingFunctions.delete(v)
        })
    }
};

function callMainProcess(func, args) {
    return new Promise((resolve) => {
        const id = crypto.randomUUID();

        AnimuPendingFunctions.set(id, resolve);
        self.postMessage({
            type: "API_FUNCTION",
            uuid: id,
            value: func,
            args: args
        });
    });
}

import("CHANGETOPLUGIN").then((v) => {
    window["loadedPlugin"] = new v.default(window["config"])
    self.postMessage({
        type: "PLUGIN_METADATA",
        value: window["loadedPlugin"]["metadata"],
    });
})
`

class WorkerWrapper implements WorkerWrapperInstance {
    instance: Worker | undefined

    plugin_instance: playerPluginInstanceFormat | informationPluginFormat | undefined

    pendingRequest = new Map<string, (value: unknown) => void>()
    otherDataPermision: boolean = false
    ignoreFunctions: boolean = false

    pluginData: PluginMetadataFormat = {
        version: "",
        name: "Worker",
        author: "Worker",
        type: "player"
    }

    weakRefCachce: { ref: WeakRef<{}>, id: string }[] = []
    intervalCache: NodeJS.Timeout | undefined

    pluginFunctionsURL: string = ""
    pluginURL: string = ""
    payloadURL: string = ""

    wrapperFunction = async (func: string, value?: { [key: string]: any }, stay: boolean = false): Promise<any> => {
        if (this.plugin_instance) {
            try {
                return await this.plugin_instance[func](...Object.values(value ?? {}))
            } catch (error) {
                return undefined
            }
        }

        return new Promise((resolve, reject) => {
            if (!this.instance) return reject(new Error("Instance Dosen't Exist"))
            const id = crypto.randomUUID();

            this.pendingRequest.set(id, resolve);
            this.instance.postMessage(unwrap({
                type: "RUN_FUNCTION",
                uuid: id,
                value,
                func,
                stay
            }));
        });
    }

    wrapperObjectFunction = async (value, uuid): Promise<any> => {
        return new Promise((resolve, reject) => {
            if (!this.instance) return reject(new Error("Instance Dosen't Exist"))

            this.pendingRequest.set(uuid, resolve);
            this.instance!.postMessage({
                type: "RESULT",
                uuid: uuid,
                value: JSON.parse(JSON.stringify(value)),
                stay: true
            });
        });
    }

    detectObjectHasAFunction = (object): any => {
        let finalObject: any[] | { [key: string]: any } = Array.isArray(object) ? [] : {}
        if (typeof object == "string") return object
        if (object == undefined || object == null) return object

        if (Array.isArray(object)) {
            for (let index = 0; index < object.length; index++) {
                const element = object[index];
                finalObject.push(this.detectObjectHasAFunction(element))
            }
        } else {
            for (const [key, value] of Object.entries(object)) {
                if (Array.isArray(value)) {
                    finalObject = {
                        ...finalObject,
                        [key]: this.detectObjectHasAFunction(value)
                    }
                    continue
                }

                if (value && value["callbackID"]) {
                    finalObject = {
                        ...finalObject,
                        [key]: async (...args) => this.wrapperObjectFunction(args, value!["callbackID"])
                    }
                } else {
                    finalObject = {
                        ...finalObject,
                        [key]: value
                    }
                }
            }
        }

        return finalObject
    }

    runInstancePlugin = async (pluginCode: string, config?: { [key: string]: any }): Promise<PluginMetadataFormat> => {
        const randomuuid = crypto.randomUUID()

        window[randomuuid] = {
            request: request,
            yt_dlp: window.api.yt_dlp,
            requestCloudflare: requestCloudflare,
            savePluginConfig: (config) => SavePluginConfig(this.pluginData["name"], config),
            getConfig: () => defaultConfigWeb
        }

        const functionblob = new Blob([pluginFunctions.replaceAll("CHANGE_THIS_FOR_UUID_BEACUSE_INSTANCE", randomuuid)], { type: "text/javascript" });
        this.pluginFunctionsURL = URL.createObjectURL(functionblob);

        const blob = new Blob([detectIndex(pluginCode, this.pluginFunctionsURL)], { type: "text/javascript" });
        this.pluginURL = URL.createObjectURL(blob);

        try {
            const module = await import(/* @vite-ignore */ this.pluginURL);
            delete window[randomuuid]

            if (!module["default"]) throw new Error("Failed Find Module")

            this.plugin_instance = new module["default"](config)
            if (!this.plugin_instance) return this.pluginData

            this.pluginData = this.plugin_instance["metadata"]


            return this.plugin_instance["metadata"]
        } finally {
            delete window[randomuuid]
        }
    }

    runInstance = async (pluginCode: string, config?: { [key: string]: any }): Promise<PluginMetadataFormat> => {
        if (getConfig()["plugins"]["userWorker"] == false) {
            return await this.runInstancePlugin(pluginCode, config)
        }

        const blob = new Blob([pluginFunctions], { type: "text/javascript" });
        this.pluginFunctionsURL = URL.createObjectURL(blob);

        if (!pluginCode.startsWith("http")) {
            const blobCode = new Blob([detectIndex(pluginCode, this.pluginFunctionsURL)], { type: "text/javascript" });
            this.pluginURL = URL.createObjectURL(blobCode);
        }

        let payload = WorkerPayload.replace("CHANGETOPLUGIN", this.pluginURL).replace(`"PLEASE_REPLACE_ME_ANIMU_FOR_NEW_INFORMATION_WORKER"`, JSON.stringify({
            ...window["animuAppInfo"],
            themes: undefined
        }))

        /* IFDEF DEBUG|PROD */
        payload = payload.replace("CHANGE_TO_PORT_SERVER", window["serverPort"])
        /* ENDIF */

        payload = payload.replace(`"CHANGE_TO_CONFIG_WHEN_ARE_PERMISIONS"`, JSON.stringify(config))

        const payloadBLob = new Blob([payload], { type: "text/javascript" });
        this.payloadURL = URL.createObjectURL(payloadBLob);

        const worker = new Worker(this.payloadURL);

        worker.onerror = (ev) => {
            console.error(ev)
        }

        let resolvePromise: (val: PluginMetadataFormat) => void = () => ""
        const promise = new Promise((resolve: (val: PluginMetadataFormat) => void) => {
            resolvePromise = resolve;
            setTimeout(() => {
                resolve({
                    version: "",
                    name: "",
                    author: "",
                    type: "player"
                })
            }, 1000)
        });

        worker.onmessage = async (event: MessageEvent<any>) => {
            const data = event.data

            /* IFDEF DEBUG */
            console.warn("PluginManager/onmessage", data)
            /* ENDIF */

            /* IFDEF PROD|WEB */
            if (data["type"] == "log") {
                logger.AddLog(data["message"], data["level"])
                return
            }
            /* ENDIF */

            if (data.type === "RESULT" && data["uuid"]) {
                const resolve = this.pendingRequest.get(data.uuid);
                if (!resolve) return

                let finalObject = {}
                if (typeof data["value"] == "object") finalObject = this.detectObjectHasAFunction(data["value"])

                if (data["stay"] && Object.entries(finalObject).length > 0) {

                    this.weakRefCachce = [
                        ...this.weakRefCachce,
                        {
                            ref: new WeakRef(finalObject),
                            id: data["uuid"]
                        }
                    ]
                }

                console.warn(`${this.pluginData["name"]} Results`, finalObject)

                resolve(Object.entries(finalObject).length > 0 ? finalObject : data.value);
                if (!data["stay"]) this.pendingRequest.delete(data.uuid);
            }

            if (data["type"] === "API_FUNCTION" && data["uuid"]) {
                if (!data["value"]) return

                if (data["value"] == "saveConfig" && this.pluginData["name"] != "Worker") {
                    let tmp = data["args"]
                    if (!Array.isArray(tmp)) return

                    SavePluginConfig(this.pluginData["name"], tmp)

                    worker.postMessage({
                        type: "RESULT",
                        value: undefined,
                        uuid: data["uuid"]
                    })
                    return
                }

                if (data["value"] == "getConfig" && this.pluginData["name"] != "Worker") {
                    worker.postMessage({
                        type: "RESULT",
                        value: await GetPluginConfig(this.pluginData["name"]),
                        uuid: data["uuid"]
                    })
                    return
                }

                const availbeFunctions: { name: string, func: (...args) => Promise<any>, ignore?: boolean }[] = [{
                    name: "request",
                    func: request as any
                },
                /* IFDEF DEBUG|PROD */
                {
                    name: "yt-dlp",
                    func: window.api.yt_dlp.run
                },
                {
                    name: "requestCloudflare",
                    func: requestCloudflare,
                    ignore: true,
                }
                    /* ENDIF */
                ]

                const tmp = availbeFunctions.find((v) => v["name"] == data["value"])
                if (!tmp) {
                    worker.postMessage({
                        type: "RESULT",
                        value: undefined,
                        uuid: data["uuid"]
                    })
                    return
                }

                if (tmp["ignore"]) {
                    worker.postMessage({
                        type: "RESULT",
                        value: undefined,
                        uuid: data["uuid"]
                    })
                    return
                }

                try {
                    worker.postMessage({
                        type: "RESULT",
                        value: JSON.parse(JSON.stringify(await tmp["func"](...data["args"]))),
                        uuid: data["uuid"]
                    })
                } catch (error) {
                    console.error("Error Run Func", error)
                    worker.postMessage({
                        type: "RESULT",
                        value: undefined,
                        uuid: data["uuid"]
                    })
                }
            }

            if (data["type"] === "PLUGIN_METADATA") {
                this.pluginData = data["value"]
                resolvePromise(data["value"])
            }
        }

        this.intervalCache = setInterval(() => {
            const cache = this.weakRefCachce.filter((v) => {
                if (!v["ref"]) return true

                if (v["ref"].deref() == undefined) {
                    console.info(`${v["id"]} cleared`)
                    return true
                }
                return false
            })

            if (this.instance) {
                this.instance.postMessage({
                    type: "CLEAR_CACHCE",
                    value: cache.map((v) => v["id"])
                })
            }
        }, 30000)

        this.instance = worker

        return promise as any
    }
    // TODO: Fix pluginURL and pluginFunctionsURL dosen't revoke
    destroy = () => {
        if (this.intervalCache) clearInterval(this.intervalCache)
        if (this.instance) this.instance.terminate()
        URL.revokeObjectURL(this.payloadURL)
        URL.revokeObjectURL(this.pluginURL)
        URL.revokeObjectURL(this.pluginFunctionsURL)
    }
}

export class playerPluginInstance implements playerPluginInstanceFormat {
    metadata: PluginMetadataFormat = {
        version: "1.0",
        name: "PluginLoader",
        author: "Owca525",
        supportLang: [],
        type: "player",
    }
    instance: WorkerWrapperInstance = undefined as any

    extractPlayerData = async (type: string, episode: episodeMetadata, id: string): Promise<playerData[]> => {
        if (!this.instance) return []
        try {
            return await this.instance.wrapperFunction("extractPlayerData", { type, episode, id }, true) as any
        } catch (error) {
            console.error("PluginManager/playerPluginInstance", error, this.metadata)
            return []
        }
    }
    extractEpisodeList = async (animeData?: AnimeData, anime_id?: string): Promise<episodeList | undefined> => {
        if (!this.instance) return undefined
        try {
            return await this.instance.wrapperFunction("extractEpisodeList", { animeData, anime_id }) as any
        } catch (error) {
            console.error("PluginManager/extractEpisodeList", error, this.metadata)
            return 
        }
    }
    extractOnlyEpisodesList = async (type: string, anime_id: string): Promise<episodeMetadata[]> => {
        if (!this.instance) return []
        try {
            return await this.instance.wrapperFunction("extractOnlyEpisodesList", { type, anime_id }) as any
        } catch (error) {
            console.error("PluginManager/extractOnlyEpisodesList", error, this.metadata)
            return []
        }
    }
    searchAnime = async (name: string, page: number, params?: FilterPluginsParams): Promise<cardData[]> => {
        if (!this.instance) return []
        try {
            return await this.instance.wrapperFunction("searchAnime", { name, page, params }) as any
        } catch (error) {
            console.error("PluginManager/searchAnime", error, this.metadata)
            return []
        }
    }

    raportStatus = async (): Promise<{ search: serverStatusData; player: serverStatusData; episodes: serverStatusData; } | undefined> => {
        if (!this.instance) return undefined
        try {
            return await this.instance.wrapperFunction("raportStatus") as any
        } catch (error) {
            console.error("PluginManager/raportStatus", error, this.metadata)
            return
        }
    };

    onChangeConfig = async (config: PluginConfigFormat[]) => {
        if (!this.instance) return false
        try {
            return await this.instance.wrapperFunction("onChangeConfig", { config }) as any
        } catch (error) {
            console.error(`PluginManager/onChangeConfig`, error, this.metadata)
            return false
        }
    };

    CreateInstance = async (plugin: PluginLoadedFormat): Promise<void> => {
        this.instance = new WorkerWrapper()
        this.metadata = await this.instance.runInstance(plugin["code"], plugin["config"])
    }

    clear = () => {
        if (this.instance) this.instance.destroy()
    }
}

export class InformationPluginInstance implements informationPluginInstanceFormat {
    metadata: PluginMetadataFormat = {
        version: "1.0",
        name: "PluginLoader",
        author: "Owca525",
        supportLang: [],
        type: "information",
    }
    instance: WorkerWrapperInstance = undefined as any;

    cache = new Map<string, any>()

    search = async (name: string, page: number, params?: FilterPluginsParams): Promise<SearchResponse> => {
        if (!this.instance) return { content: [], maxPage: 20, nextPage: false }
        try {
            return await this.instance.wrapperFunction("search", { name, page, params }, true) as any
        } catch (error) {
            console.error(`PluginManager/search`, error, this.metadata)
            return { content: [], maxPage: 20, nextPage: false }
        }
    }

    home = async (): Promise<{ topCards?: containerData; sections: containerData[]; } | { error: string; } | undefined> => {
        if (!this.instance) return
        if (this.cache.has("home")) return this.cache.get("home")
        try {
            const response = await this.instance.wrapperFunction("home", undefined, true) as any

            if ((!response || response["error"] || !response["topCards"] || response["sections"].length <= 0) && localStorage.getItem("information_instance_cache") != undefined) {
                if (response && response["error"]) toast(`${this.metadata.name}: ${response["error"]}`, { type: "error" })
                return JSON.parse(localStorage.getItem(`information_instance_cache_${this.metadata.name}`)!)
            }

            if (response["sections"].length > 0) {
                localStorage.setItem(`information_instance_cache_${this.metadata.name}`, JSON.stringify(response))
                this.cache.set("home", response)
                setTimeout(() => {
                    this.cache.delete("home")
                }, 900_000);
            }

            return response
        } catch (error) {
            console.error(`PluginManager/home`, error, this.metadata)
            return
        }
    }

    anime = async (id: string): Promise<AnimeData | undefined> => {
        if (!this.instance) return
        try {
            return await this.instance.wrapperFunction("anime", { id }) as any
        } catch (error) {
            console.error(`PluginManager/anime`, error, this.metadata)
            return
        }
    }

    schedule = async (airingStart: number, airingEnd: number): Promise<cardData[]> => {
        if (!this.instance) return []
        try {
            return await this.instance.wrapperFunction("schedule", { airingStart, airingEnd }) as any
        } catch (error) {
            console.error(`PluginManager/schedule`, error, this.metadata)
            return []
        }
    };

    getManga = async (id: string): Promise<AnimeData | undefined> => {
        if (!this.instance) return
        try {
            return await this.instance.wrapperFunction("getManga", { id }) as any
        } catch (error) {
            console.error(`PluginManager/getManga`, error, this.metadata)
            return
        }
    };

    onChangeConfig = async (config: PluginConfigFormat[]) => {
        if (!this.instance) return false
        try {
            return await this.instance.wrapperFunction("onChangeConfig", { config }) as any
        } catch (error) {
            console.error(`PluginManager/onChangeConfig`, error, this.metadata)
            return false
        }
    };

    login = async (content?: { [key: string]: any; }): Promise<UserData | undefined> => {
        if (!this.instance) return undefined
        try {
            return await this.instance.wrapperFunction("login", { content }) as any
        } catch (error) {
            console.error(`PluginManager/login`, error, this.metadata)
            return undefined
        }
    }

    isLogged = async () => {
        if (!this.instance) return false
        try {
            return await this.instance.wrapperFunction("isLogged") as any
        } catch (error) {
            console.error(`PluginManager/isLogged`, error, this.metadata)
            return false
        }
    }

    unLogin = async () => {
        if (!this.instance) return false
        try {
            return await this.instance.wrapperFunction("unLogin") as any
        } catch (error) {
            console.error(`PluginManager/unLogin`, error, this.metadata)
            return false
        }
    }

    updateUser = async (user) => {
        if (!this.instance) return false
        try {
            return await this.instance.wrapperFunction("updateUser", { user }) as any
        } catch (error) {
            console.error(`PluginManager/updateUser`, error, this.metadata)
            return false
        }
    }

    getUser = async () => {
        if (!this.instance) return false
        try {
            return await this.instance.wrapperFunction("getUser") as any
        } catch (error) {
            console.error(`PluginManager/getUser`, error, this.metadata)
            return false
        }
    }


    getAnimeList = async (): Promise<cardData[]> => {
        if (!this.instance) return []
        try {
            return await this.instance.wrapperFunction("getAnimeList") as any
        } catch (error) {
            console.error(`PluginManager/getAnimeList`, error, this.metadata)
            return []
        }
    };

    setAnimeInList = async (id: string, variable: animulistProps): Promise<boolean> => {
        if (!this.instance) return false
        try {
            return await this.instance.wrapperFunction("setAnimeInList", { id, variable }) as any
        } catch (error) {
            console.error(`PluginManager/setAnimeInList`, error, this.metadata)
            return false
        }
    };

    removeAnimeFromList = async (id: string): Promise<boolean> => {
        if (!this.instance) return false
        try {
            return await this.instance.wrapperFunction("removeAnimeFromList", { id }) as any
        } catch (error) {
            console.error(`PluginManager/removeAnimeFromList`, error, this.metadata)
            return false
        }
    };

    CreateInstance = async (plugin: PluginLoadedFormat): Promise<void> => {
        this.instance = new WorkerWrapper()
        this.metadata = await this.instance.runInstance(plugin["code"], plugin["config"])
    }

    clear = () => {
        if (this.instance) this.instance.destroy()
    }
}

export class PluginManager implements PluginManagerFormat {
    activePlayerPlugin: playerPluginInstanceFormat = new playerPluginInstance;
    activeInformationPlugin: informationPluginInstanceFormat = new InformationPluginInstance

    playerPluginList: PluginLoadedFormat[] = [];
    informationPluginList: PluginLoadedFormat[] = [];

    isInitializingPlugins: boolean = false;

    dummyLoader = async (plugins: { path: string; code: string; official: boolean }[]): Promise<PluginLoadedFormat[]> => {
        let LoadedMetadataPlugins: PluginLoadedFormat[] = []

        let cache: Map<string, PluginLoadedFormat["serverStatus"]> = new Map()
        try {
            const tmp = JSON.parse(localStorage.getItem("pluginStatusCachce") as any)
            const time = checkTimeDriffrentUnix(new Date().toString(), tmp["time"])
            if (time["min"] < 359 && time["hour"] <= 0) {
                tmp["plugins"].forEach((element: PluginLoadedFormat) => {
                    cache.set(element["metadata"]["name"], element["serverStatus"])
                })
            }
        } catch (error) { }

        const blobDummy = new Blob([pluginFunctions], { type: "text/javascript" });
        let dummyImportURL = URL.createObjectURL(blobDummy);

        let promiseResolve: (value: any) => void

        const promise = new Promise((resolve: (v: PluginLoadedFormat[]) => void) => {
            promiseResolve = resolve
            setTimeout(() => {
                resolve(LoadedMetadataPlugins)
            }, 2000 * plugins.length)
        })

        plugins.forEach((element) => {
            const blobCode = new Blob([detectIndex(element["code"], dummyImportURL)], { type: "text/javascript" });
            let codeURL = URL.createObjectURL(blobCode);

            const mainCode = new Blob([workerPayloadMetadataExtractor.replace("SET_WORKER_URL", codeURL)], { type: "text/javascript" });
            let mainCodeURL = URL.createObjectURL(mainCode);

            const worker = new Worker(mainCodeURL, { type: "module" });

            worker.onmessage = async (e) => {
                if (e.data["ok"]) {

                    let tmpCFG = await GetPluginConfig(e["data"]["result"]["metadata"]["name"])
                    if (tmpCFG && e["data"]["result"]["metadata"]["configFormat"]) {
                        tmpCFG = e["data"]["result"]["metadata"]["configFormat"].map((v) => tmpCFG[v["config_name"]] ? {
                            ...v,
                            value: tmpCFG[v["config_name"]]
                        } : v)
                    }

                    LoadedMetadataPlugins.push({
                        metadata: e["data"]["result"]["metadata"],
                        config: tmpCFG as any,
                        code: element["code"],
                        serverStatus: cache.get(e["data"]["result"]["metadata"]["name"]),
                        sha256: await CreateSHA256(element["code"])
                    })

                    if (LoadedMetadataPlugins.length == plugins.length) promiseResolve(LoadedMetadataPlugins)
                } else {
                    console.error("FAILED LOAD PLUGIN", e, element)
                }
                worker.terminate()
                URL.revokeObjectURL(codeURL)
                URL.revokeObjectURL(mainCodeURL)
            };
        })

        return promise
    }

    checkStatusServerInPlugins = async (hard?: boolean): Promise<void> => {
        const initialTime = dateToUnix(new Date().toString())

        getPlayerPluginList().forEach(async (element) => {
            if (element["serverStatus"] && !hard) return

            const tmp = new WorkerWrapper
            await tmp.runInstance(element["code"], element["config"])

            tmp.wrapperFunction("raportStatus").then((results) => {
                if (!results || typeof results != "object") {
                    this.playerPluginList = getPlayerPluginList().map((v) => {
                        if (v["code"] == element["code"]) return { ...element, serverStatus: undefined }
                        return v
                    })
                } else {
                    this.playerPluginList = getPlayerPluginList().map((v) => {
                        if (v["code"] == element["code"]) return { ...element, serverStatus: results }
                        return v
                    })
                }
                tmp.destroy()

                localStorage.setItem("pluginStatusCachce", JSON.stringify({
                    plugins: this.playerPluginList,
                    time: initialTime
                }))
            }).catch((error) => {
                console.error(`pluginManager/checkStatusServerInPlugins Failed Check Status of ${element["metadata"]["name"]}`, error);
                tmp.destroy()

                localStorage.setItem("pluginStatusCachce", JSON.stringify({
                    plugins: this.playerPluginList,
                    time: initialTime
                }))
            })
        })
    }

    initialPlugins = async (): Promise<void> => {
        if (this.isInitializingPlugins) return new Promise((resolve) => {
            let interval = setInterval(() => {
                if (!this.isInitializingPlugins) {
                    clearInterval(interval)
                    resolve()
                }
            }, 100)
        })

        this.isInitializingPlugins = true

        console.time('Animu Plugin Initializer Timer');

        const importedModules = import.meta.glob("../plugins/*.ts", {
            eager: true,
            query: "?compiledRaw",
            import: "default"
        })

        let moduleList = Object.entries(importedModules).map(([path, code]) => ({
            path,
            code: code as string,
            official: true
        }))

        moduleList = [
            ...moduleList,
            ...(await getPluginsList()).map((v) => ({
                path: v["file"],
                code: v["content"],
                official: v["type"] == "official"
            }))
        ].filter((v) => v["code"] != "")

        console.time('Plugins Taken Metadata');
        let pluginsMetadata = await this.dummyLoader(moduleList)
        console.timeEnd('Plugins Taken Metadata');

        console.warn("Plugin Metadata", pluginsMetadata)

        pluginsMetadata = pluginsMetadata.filter((item, _, arr) => {
            return !arr.some(
                other =>
                    other.metadata.name === item.metadata.name &&
                    semver.gt(semver.coerce(other.metadata.version) as any, semver.coerce(item.metadata.version) as any)
            );
        })

        pluginsMetadata = pluginsMetadata.filter(
            (item, index, self) =>
                index === self.findIndex(i => i.metadata.name === item.metadata.name)
        )

        console.warn("Checked Plugin Metadata", pluginsMetadata)

        this.informationPluginList = structuredClone(pluginsMetadata).filter((v) => v["metadata"]["type"] == "information")
        this.playerPluginList = structuredClone(pluginsMetadata).filter((v) => v["metadata"]["type"] == "player")
        if (this.informationPluginList.length <= 0) throw Error("No Information Plugin Critial State")
        if (this.playerPluginList.length <= 0) throw Error("No Player Plugins Critial State")
        this.isInitializingPlugins = false
        console.timeEnd('Animu Plugin Initializer Timer');
    }

    changePlayerPlugin = async (name: string): Promise<playerPluginFormat> => {
        if (this.activePlayerPlugin.metadata.name == name) return this.activePlayerPlugin

        console.time('Player Plugin Change Timer');
        let findedPlugin = this.playerPluginList.find((p) => p["metadata"]["name"] == name);

        if (!findedPlugin) findedPlugin = this.playerPluginList[0]

        this.activePlayerPlugin.clear()
        await this.activePlayerPlugin.CreateInstance(findedPlugin)

        setPlayerPlugin(this.activePlayerPlugin)
        console.timeEnd('Player Plugin Change Timer');
        return this.activePlayerPlugin
    }

    changeInformationPlugin = async (name: string): Promise<informationPluginFormat> => {
        if (this.activeInformationPlugin.metadata.name == name) return this.activeInformationPlugin

        console.time('Information Plugin Change Timer');
        let findedPlugin = this.informationPluginList.find((p) => p["metadata"]["name"] == name);

        if (!findedPlugin) findedPlugin = this.informationPluginList[0]

        this.activeInformationPlugin.clear()
        await this.activeInformationPlugin.CreateInstance(findedPlugin)

        setInformationPlugin(this.activeInformationPlugin)
        console.timeEnd('Information Plugin Change Timer');
        return this.activeInformationPlugin
    }

    checkUpdates = async (): Promise<pluginRepoExpanded[]> => {
        const config = getConfig()
        let tmp: pluginRepoExpanded[] = []

        for (let index = 0; index < config.plugins.repoURL.length; index++) {
            const element = config.plugins.repoURL[index];
            const resp = await request(`${element}/database.json`)

            if (!resp["success"] || !resp["json"]) continue

            tmp = [...tmp, ...resp["json"].map((v) => ({ ...v, repoURL: element }))];
        }

        localStorage.setItem("AnimuPluginDatabase ", JSON.stringify(tmp))
        setPluginRepo(tmp)
        saveConfig(updateObject("plugins.lastTimeCheck", dateToUnix(new Date().toString()), config))

        const plugins = [...this.informationPluginList, ...this.playerPluginList]

        const reloadPlugin = tmp.filter((plugin) => {
            const tmp = plugins.find((v) => v.metadata.name == plugin.name)
            if (!tmp) return false

            const ver1 = semver.coerce(plugin.name)
            const ver2 = semver.coerce(tmp.metadata.version)

            if (!ver1 || !ver2) return false

            return semver.gt(ver1, ver2)
        })

        for (let index = 0; index < reloadPlugin.length; index++) {
            const element = reloadPlugin[index];
            this.installPlugin(element)
        }

        return tmp
    }

    installPlugin = async (plugin: pluginRepoExpanded): Promise<void> => {
        const plugins = [...this.informationPluginList, ...this.playerPluginList]

        const tmp = plugins.find((v) => v.metadata.name == plugin.name)
        if (tmp) {
            const id = toast(`Update ${plugin.name} from ${tmp["metadata"]["version"]} to ${plugin.ver}`, { type: "loading", noTimer: true })
            await window.api.plugins.installUpdate(plugin)
            updateToast(id, `Update Succesfully Installed for ${plugin["name"]}`, { type: "success", noTimer: false })

            // if (this.activeInformationPlugin["metadata"]["name"] == plugin["name"] || this.activePlayerPlugin["metadata"]["name"] == plugin["name"]) {
            //     if (location.href.endsWith("player") && plugin["type"] == "player") {

            //         let interval = setInterval(() => {
            //             if (location.href.endsWith("player")) return

            //             clearInterval(interval)

            //         }, 10000)

            //     }
            // }
        } else {
            const id = toast(t(`Instaling Plugin ${plugin["name"]}`), { type: "loading", noTimer: true })
            await window.api.plugins.installUpdate(plugin)
            updateToast(id, t(`Succesfully Installed Plugin: ${plugin["name"]}`), { type: "success", noTimer: false })
        }

        await this.initialPlugins()
    }
}

export default new PluginManager()