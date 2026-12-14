import { Button, HStack, List, ProgressView, Section, Spacer, Text, useEffect, useState } from 'scripting'
import { perform, Notice } from '../components'
import { errorMessage } from '../parse'
import { batches, cancelBatch, jobs, watchJobs, resume, pause, cancel } from '../downloads'

type FileEntry = { title: string; name: string; path: string }

export async function downloads() {
  const root = FileManager.documentsDirectory + '/红果'
  const rows: FileEntry[] = []
  if (!(await FileManager.isDirectory(root)) || (await FileManager.isLink(root))) return rows
  for (const folder of await FileManager.readDirectory(root)) {
    if (!/^[^./\\]+-\d+$/.test(folder)) continue
    const dir = root + '/' + folder
    if ((await FileManager.isLink(dir)) || !(await FileManager.isDirectory(dir))) continue
    const names = (await FileManager.readDirectory(dir)).filter(n => /^第\d+集\.mp4$/.test(n))
    names.sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)))
    for (const name of names) {
      const path = dir + '/' + name
      if (!(await FileManager.isLink(path)) && (await FileManager.isFile(path)))
        rows.push({ title: folder.replace(/-\d+$/, ''), name, path })
    }
  }
  return rows
}

export function DownloadsView() {
  const [queue, setQueue] = useState(jobs)
  const [files, setFiles] = useState<FileEntry[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => watchJobs(() => setQueue(jobs())), [])
  useEffect(() => {
    let active = true
    downloads()
      .then(list => {
        if (active) setFiles(list)
      })
      .catch(e => {
        if (active) setError(errorMessage(e))
      })
    return () => {
      active = false
    }
  }, [queue.length])
  return (
    <List navigationTitle="下载管理" listStyle="insetGroup">
      {batches(queue).map(batch => (
        <Section
          key={batch.id}
          header={
            <Text>
              {batch.total > 1 ? batch.title + ' · 剩余 ' + batch.remaining + '/' + batch.total + ' 集' : '下载任务'}
            </Text>
          }
        >
          {batch.tasks.map(job => (
            <HStack key={job.key}>
              {job.status === 'running' ? <ProgressView /> : null}
              <Text lineLimit={1}>{job.title}</Text>
              <Text font="caption">第 {job.number} 集</Text>
              <Spacer />
              {job.status === 'paused' || job.status === 'failed' ? (
                <Button
                  title={job.status === 'failed' ? '重试' : '继续'}
                  buttonStyle="borderless"
                  action={() => resume(job.key)}
                />
              ) : (
                <Button title="暂停" buttonStyle="borderless" action={() => pause(job.key)} />
              )}
              <Button
                title="取消"
                systemImage="xmark.circle"
                buttonStyle="borderless"
                labelStyle="iconOnly"
                action={() => cancel(job.key)}
              />
            </HStack>
          ))}
          {batch.remaining > 1 ? (
            <Button
              title="取消本批下载"
              role="destructive"
              action={() =>
                perform(async () => {
                  if (await Dialog.confirm('取消《' + batch.title + '》剩余下载？已下载的文件会保留。'))
                    cancelBatch(batch.id)
                })
              }
            />
          ) : null}
        </Section>
      ))}
      {error ? (
        <Notice message={error} />
      ) : !files ? (
        <ProgressView />
      ) : !files.length && !queue.length ? (
        <Notice message="暂无下载" />
      ) : null}
      {Array.from(new Set(files?.map(f => f.title))).map(title => (
        <Section key={title} header={<Text>{title}</Text>}>
          {files
            ?.filter(f => f.title === title)
            .map(file => (
              <HStack
                key={file.path}
                trailingSwipeActions={{
                  actions: [
                    <Button
                      title="删除"
                      role="destructive"
                      action={() =>
                        perform(async () => {
                          if (!(await Dialog.confirm('删除《' + title + '》的' + file.name + '？'))) return
                          if ((await FileManager.isLink(file.path)) || !(await FileManager.isFile(file.path)))
                            throw Error('文件已改变，请刷新')
                          await FileManager.remove(file.path)
                          setFiles(old => old?.filter(f => f.path !== file.path) || [])
                        })
                      }
                    />
                  ]
                }}
              >
                <Button
                  title={file.name.replace('.mp4', '')}
                  systemImage="play.fill"
                  buttonStyle="plain"
                  action={() =>
                    perform(() => QuickLook.previewURLs(['file://' + encodeURI(file.path).replace(/#/g, '%23')]))
                  }
                />
                <Spacer />
                <Button
                  title="分享"
                  systemImage="square.and.arrow.up"
                  labelStyle="iconOnly"
                  buttonStyle="borderless"
                  action={() => perform(() => ShareSheet.present([file.path]))}
                />
              </HStack>
            ))}
        </Section>
      ))}
    </List>
  )
}
