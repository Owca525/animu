import { createSignal, onCleanup, onMount } from "solid-js";
import { GenerateSha256 } from "../functions";

type UseResponseOptions<T, TData> = {
    queryKey: T;
    queryFn: (Key: T) => Promise<TData>;
    onRequestDone?: (response: TData, key: T) => Promise<void> | void
    cacheTime?: number
    removeOnClenup?: boolean
    disable?: boolean
};

let cache: Map<string, { data: any, query: any }> = new Map();

export function useResponse<T, TData>(options: UseResponseOptions<T, TData>) {
    const [loading, setLoading] = createSignal<boolean>(false);
    const [error, setError] = createSignal<boolean>(false);
    const [data, setData] = createSignal<TData>()
    const [forceRefetch, setForceRefetch] = createSignal<boolean>(false);
    const [Initial, setInitial] = createSignal<boolean>(true);

    const [token, setToken] = createSignal<string>("")

    const { queryKey: rawKey, queryFn, cacheTime, removeOnClenup, disable } = options;

    const [dissable, setDissable] = createSignal<boolean>(disable ? true : false);
    const [queryData, setQueryData] = createSignal<T>(rawKey);
    // function getQueryKey() {
    //     return queryData().map((value) => typeof value === "function" ? (value as Accessor<T>)() : value)
    // };

    let cacheTimeOut: NodeJS.Timeout | undefined

    // Changing to fetch because i can't manage when useResource start request
    async function fetchData() {
        setLoading(true)
        setError(false)
        setInitial(false)

        const tmpToken = crypto.randomUUID()

        setToken(tmpToken)

        try {
            if (dissable()) return undefined
            const queryKey = queryData()
            const sha256 = await GenerateSha256(JSON.stringify(queryKey))
            if (!forceRefetch() && cache.has(sha256)) {

                const tmp = cache.get(sha256)
                if (!tmp) return setData(undefined)

                try {
                    if (options.onRequestDone) await options.onRequestDone(tmp["data"], tmp["query"])
                } catch (error) {console.error(error)}

                setLoading(false)
                setError(false)

                return setData(tmp["data"])
            }
            setForceRefetch(false)

            let data = await queryFn(queryKey)
            if (cacheTime) makeCache({ data, query: queryKey }, sha256)

            if (tmpToken != token()) return

            try {
                if (options.onRequestDone) options.onRequestDone(data, queryKey)
            } catch (error) {console.error("useResponse/fetchData", error)}

            setData(data as any)
            setLoading(false)
            setError(false)

        } catch (error) {
            console.error("useResponse Error", error)

            if (tmpToken != token()) return
            setError(true)
            setLoading(false)
            setData(undefined)
            
            try {
                if (options.onRequestDone) options.onRequestDone(undefined as any, queryData())
            } catch (error) {console.error("useResponse/fetchData/onRequestDone", error)}
        }
    }

    async function makeCache(data: any, sha256: string) {
        if (!cacheTime) return
        cache.set(sha256, data)
        cacheTimeOut = setTimeout(() => {
            cache.delete(sha256)
        }, cacheTime);
    }

    function Refetch(queryKey?: T, force?: boolean) {
        setDissable(false)
        if (queryKey) setQueryData(queryKey as any)
        if (force) setForceRefetch(force)
        fetchData()
    }

    onMount(async () => {
        if (dissable()) return
        await fetchData()
    })

    onCleanup(() => {
        if (removeOnClenup && cacheTimeOut) clearTimeout(cacheTimeOut)
    })

    return { data, loading, error, Refetch, Initial, queryData };
}

