import { closeDialog, showDialog } from "@renderer/utils/context/DialogContext";
import { AnimeData, episodeMetadata, playerData, PlayerTmpProps, SettingsConfig } from "@renderer/utils/types";

import "./player.css"
import { changeTitleAnimu, convertEpisode, dateToUnix, detectTitle, refetchHistory } from "@renderer/utils/functions";
import Button from "@renderer/components/buttons";

import { SaveHistory } from "@renderer/utils/FilesManager/history";
import { useNavigate } from "@solidjs/router";
import { getConfig } from "@renderer/utils/stores/config";
import { createSignal, lazy, Match, onCleanup, onMount, Suspense, Switch } from "solid-js";
// import ExternalPlayer from "./externalPlayer";
import { useResponse } from "@renderer/utils/hooks/useResponse";
import { useI18n } from "@renderer/utils/i18n";
import { addToAnimuList, updateDataInAnimulist } from "@renderer/utils/FilesManager/animulist";
import { getSocket, getSocketRoom, informationCache, PlayerCache, setIncognitoMode } from "@renderer/utils/stores/global";
import { createStore } from "solid-js/store";
import { SheepShortcut } from "@renderer/utils/hooks/useKeyPress";
import pluginManager from "@renderer/utils/pluginManager";
// import Player from "./Player";

const Player = lazy(() => import('./Player'))

const player = () => {
    const { t } = useI18n()
    const anime_data: PlayerTmpProps = PlayerCache.player
    const navigate = useNavigate()
    const config: SettingsConfig = getConfig();

    if (!anime_data || !anime_data.saveData || !anime_data.episodelist || !anime_data.anime) {
        showDialog({
            type: "error",
            title: t("player.errors.error"),
            description: t("player.errors.missing"),
            buttons: [{
                title: t("dialog.return"),
                onClick: () => leave()
            }]
        })
        return
    }

    const [player_request, updatePlayerRequest] = createSignal<playerData[]>([])
    // const [FatalError, updatePlayerRequest] = createSignal<playerData[]>([])

    const [episode, episodeUpdate] = createStore({
        current: anime_data.saveData.episode as string,
        type: anime_data.saveData.type as string,
        list: anime_data.episodelist,
        time: anime_data["saveData"]["last_Time"]
    })
    // const [externalPlayerType, setexternalPlayerType] = createSignal<"Movian" | "VLC" | "Mpv" | "ChromeCast">(config.Player.external.type)
    const response = useResponse(
        {
            queryKey: {
                player_id: anime_data.anime?.player_ID,
                episode: episode.list.find((v) => v.ep == episode.current),
                type: episode.type,
                plugin: JSON.stringify(anime_data.saveData["pluginName"])
            },
            queryFn: async (queryKey) => {
                updatePlayerRequest([])
                /* IFDEF DEBUG */
                console.warn("Player/useResponse queryKey", queryKey)
                /* ENDIF */

                if (!queryKey["player_id"] || !queryKey["type"] || !queryKey["episode"]) {
                    console.error("THIS CAN'T HAPPEN IF Happen then something is wrong with queryKey, episode, queryFetch/player", queryKey)
                    return []
                }

                if (queryKey["type"].includes("Animu_Player_Overwriter_Mode")) return window["playerOverWriteContent"]

                let pluginPlayer = await pluginManager.changePlayerPlugin(anime_data.saveData?.pluginName ? anime_data.saveData.pluginName : "")
                /* IFDEF DEBUG */
                console.warn("Player/useResponse pluginPlayer", pluginPlayer)
                /* ENDIF */
                return await pluginPlayer.extractPlayerData(queryKey["type"], queryKey["episode"], queryKey["player_id"])
            },
            cacheTime: 3600000,
            onRequestDone: (data, key): any => {
                if (typeof data == "undefined" || !key["episode"]) {
                    showErrorDialog()
                    return updatePlayerRequest([])
                }

                if (key["episode"]["ep"] != episode["current"]) return response.Refetch({
                    player_id: anime_data.anime?.player_ID,
                    episode: episode.list.find((v) => v.ep == episode["current"]),
                    type: episode.type,
                    plugin: JSON.stringify(anime_data.saveData["pluginName"])
                }, true)

                updatePlayerRequest(data)
            }
        }
    )

    function setNewEpisode(ep: string) {
        episodeUpdate({
            current: ep,
            time: 0
        })

        changeTitleAnimu(detectTitle({ title: anime_data.anime.title, ep: episode["current"], format: anime_data["anime"]["format"] }))

        response.Refetch({
            player_id: anime_data.anime?.player_ID,
            episode: episode.list.find((v) => v.ep == ep),
            type: episode.type,
            plugin: JSON.stringify(anime_data.saveData["pluginName"])
        })

        updateHistory()

        if (getSocket()) {
            const socket = getSocket()
            socket?.emit("player:nextepisode", { roomName: getSocketRoom(), data: { actual: episode["current"], type: episode["type"], episodelist: episode["list"], time: episode["time"] } })
        }
    }

    function updateHistory() {
        if (!anime_data || !anime_data.anime) return
        SaveHistory({
            saveData: {
                ...anime_data.saveData,
                pluginName: anime_data.saveData?.pluginName ? anime_data.saveData.pluginName : "",
                last_Time: 0,
                isStarted: true,
                type: episode.type,
                episode: episode.current,
            },
            AnimeData: {
                ...anime_data.anime,
                nextAiringEpisode: undefined
            }
        })
        refetchHistory()

        if (anime_data.animulist && anime_data.animulist.status == "CURRENT") {
            updateDataInAnimulist(anime_data.anime.id, {
                AnimeData: anime_data.anime,
                animulist: {
                    ...anime_data.animulist,
                    status: "CURRENT",
                    progress: convertEpisode(episode.current),
                    lastUpdate: dateToUnix()
                }
            })
        }
    }

    SheepShortcut(["Escape"], () => {
        leave()
    });

    onMount(() => {
        window.addEventListener("beforeunload", SaveTempData)

        /* IFDEF DEBUG */
        window["player_response"] = response;
        /* ENDIF */

        if (anime_data.saveData.pluginName == "Animu_Player_Overwriter_Mode") setIncognitoMode(true)

        if (getSocket()) {
            const socket = getSocket()
            socket?.emit("player:init", {
                roomName: getSocketRoom(),
                data: {
                    anime: anime_data.anime,
                    saveData: anime_data.saveData,
                    temp: { episode: episode.current, type: episode.type, episodes: episode.list },
                    owcapierdolik: window["playerOverWriteContent"]
                }
            })
            socket?.on("player:changepisode", (data) => {
                episodeUpdate({
                    current: data["actual"],
                    type: data["type"],
                    list: data["episodelist"],
                    time: data["time"]
                })
                response.Refetch({
                    player_id: anime_data.anime?.player_ID,
                    episode: data.actual,
                    type: data.type,
                    plugin: ""
                })
            })
        }

        changeTitleAnimu(detectTitle({ title: anime_data.anime.title, ep: episode["current"], format: anime_data["anime"]["format"] }))
        SaveHistory({
            saveData: {
                ...anime_data.saveData,
                last_Time: anime_data.saveData.last_Time,
                isStarted: anime_data.saveData.last_Time == 0,
                type: episode.type,
                episode: episode.current
            },
            AnimeData: {
                ...anime_data.anime,
                nextAiringEpisode: undefined,
                recommendations: undefined
            }
        })

        if (!anime_data.animulist) {
            addToAnimuList({
                status: "CURRENT",
                score: 0,
                reapeat: 0,
                startWatch: dateToUnix(),
                endWatch: 0,
                added: dateToUnix(),
                lastUpdate: dateToUnix(),
                progress: convertEpisode(episode.current)
            }, {
                ...anime_data.anime,
                nextAiringEpisode: undefined,
                recommendations: undefined
            })
            return
        }

        if (anime_data.animulist.status == "PLANNING" || anime_data.animulist.status == "CURRENT") {
            updateDataInAnimulist(anime_data.anime.id, {
                AnimeData: anime_data.anime,
                animulist: {
                    ...anime_data.animulist,
                    status: "CURRENT",
                    progress: convertEpisode(episode.current),
                    lastUpdate: dateToUnix()
                }
            })
        }
    })

    onCleanup(() => {
        window.removeEventListener("beforeunload", SaveTempData)
        if (getSocket()) {
            const socket = getSocket()
            socket?.off("player:nextepisode")
        }
    })

    function showErrorDialog() {
        showDialog({
            type: "error",
            title: t("player.errors.error"),
            description: t("player.error.notfound"),
            buttons: [
                {
                    title: t("dialog.return"),
                    onClick: () => leave()
                },
                {
                    title: t("dialog.retry"),
                    onClick: () => response.Refetch({
                        player_id: anime_data.anime?.player_ID,
                        episode: episode.list.find((v) => v.ep == episode.current),
                        type: episode.type,
                        plugin: JSON.stringify(anime_data.saveData["pluginName"])
                    }, true)
                }
            ]
        })
        return loadingAnimation(leave, { data: anime_data?.anime as any, ep: episode.current }, episode)
    }

    function SaveTempData() {
        if (PlayerCache.player["animulist"]) {
            updateDataInAnimulist(PlayerCache.player.anime.id, {
                AnimeData: PlayerCache.player["anime"],
                animulist: PlayerCache.player["animulist"]
            })
        }

        SaveHistory({
            AnimeData: PlayerCache.player.anime,
            saveData: PlayerCache.player.saveData
        })
    }

    async function leave() {
        SaveTempData()
        /* IFDEF DEBUG|PROD */
        window.BrowserWindow.setFullscreen(false)
        /* ENDIF */

        /* IFDEF WEB */
        document.exitFullscreen()
        /* ENDIF */
        closeDialog()

        if (!anime_data) return

        if (anime_data["saveData"]["pluginName"] == "Animu_Player_Overwriter_Mode") {
            setIncognitoMode(false)
            return navigate("/")
        }

        if (anime_data.continewatch) return navigate("/")
        if (config.Player.general.PlayerBehavior === "home") navigate("/")
        else {
            informationCache.update({ 
                anime: PlayerCache.player.anime, 
                animulist: PlayerCache.player.animulist, 
                saveData: PlayerCache.player.saveData, 
                DontOverWrite: true 
            })
            navigate("/info")
        }
    }

    function FindEpisode(ep: string): episodeMetadata {
        const finded = episode.list.find((v) => v["ep"] == ep)
        if (!finded) return { ep: ep }
        return finded
    }

    return (
        <Switch>
            <Match when={response.error() && !response.loading() && player_request().length <= 0}>
                {showErrorDialog()}
            </Match>
            <Match when={response.loading() && !response.error() && player_request().length <= 0}>
                {loadingAnimation(leave, { data: anime_data?.anime as any, ep: episode.current }, episode)}
            </Match>
            {/* <Match when={response.data() && !response.loading() && !response.error() && config.Player.external.enable}>
                <ExternalPlayer
                    animeData={{
                        AnimeData: anime_data.data,
                        saveData: anime_data.save
                    }}
                    playerData={response.data()!}
                    time={extractionData().time}
                    setNextEpisode={setNewEpisode}
                    now_episodes={{ episode: extractionData().actual, type: extractionData().type, episodes: extractionData().episodelist }}
                    externalPlayerData={{ onChage: (data) => setexternalPlayerType(data), current: externalPlayerType() }}
                />
            </Match> */}
            <Match when={player_request().length > 0 && !response.loading() && !response.error()}>
                <Suspense fallback={loadingAnimation(leave, { data: anime_data?.anime as any, ep: episode.current }, episode)}>
                    <Player
                        type="player"
                        metadata={player_request()}
                        playerTitle={detectTitle({ title: anime_data["anime"]["title"], ep: episode.current, format: anime_data["anime"]["format"] })}
                        anime={{
                            AnimeData: anime_data.anime,
                            saveData: anime_data.saveData,
                            animulist: anime_data.animulist
                        }}
                        ep_metadata={{ current: FindEpisode(episode.current), type: episode.type, list: episode.list }}
                        onChangeEpisode={setNewEpisode}
                        setTime={episode.time}
                        onExitPlayer={leave}
                    />
                </Suspense>
            </Match>
            <Match when={!response.error() && !response.loading() && player_request().length <= 0 && response.data() == undefined}>
                {loadingAnimation(leave, { data: anime_data?.anime as any, ep: episode.current }, episode)}
            </Match>
        </Switch>
    )
}

function getCurrentImage(currentdata: { current: string, type: string, list: episodeMetadata[], time: number }): string | undefined {
    const finded = currentdata.list.find((element) => element.ep == currentdata.current && element.img ? element.img : undefined)
    return finded ? finded["img"] : undefined
}

function loadingAnimation(leave: () => void, anime_data: { data: AnimeData, ep: string }, currentdata: { current: string, type: string, list: episodeMetadata[], time: number }) {
    return (
        <div class="player-loading-container" style={{ "background-image": `url(${getCurrentImage(currentdata)})` }}>
            <div class="player-loading-container-black"></div>
            <div class="player-loading-top">
                <Button icon='arrow_back' ButtonClass='player-buttons' iconClassName="player-button-icons" onClick={leave} />
                <div class="player-title ">{detectTitle({
                    title: anime_data.data.title,
                    ep: currentdata.current
                })}</div>
            </div>
            <div class="player-loading-animation-container show" style={{ "max-height": "min-content" }}>
                <div class="material-symbols-outlined player-waiting">progress_activity</div>
            </div>
        </div>
    )
}

export default player